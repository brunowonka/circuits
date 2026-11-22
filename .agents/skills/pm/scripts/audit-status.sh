#!/usr/bin/env bash
set -euo pipefail

# Audits 1-to-1 requirement ID parity between the normative spec files and STATUS.md,
# and prints exact [x] / [~] / [ ] rollup counts per domain.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$ROOT_DIR"

SPEC_FILES=("REQUIREMENTS.md" "ARCHITECTURE.md" "COMPONENTS.md" "CODE_STYLE.md")
STATUS_FILE="STATUS.md"

for f in "${SPEC_FILES[@]}" "$STATUS_FILE" "PLAN.md"; do
  if [[ ! -f "$f" ]]; then
    echo "ERROR: Missing expected document: $f" >&2
    exit 1
  fi
done

# Extract canonical IDs defined in the four spec files:
# Matches REQ-XXX-NNN, ARCH-NNN, IPC-NNN, COMP-NNN, STYLE-XX-NNN
SPEC_IDS="$(grep -hEo '\b(REQ-[A-Z]+-[0-9]{3}|ARCH-[0-9]{3}|IPC-[0-9]{3}|COMP-[0-9]{3}|STYLE-[A-Z]+-[0-9]{3})\b' "${SPEC_FILES[@]}" | sort -u)"

# Extract tracked row IDs from STATUS.md table rows starting with | `[x/~ ]` | **ID** |
STATUS_IDS="$(grep -Eo '^\| `\[[ x~]\]` \| \*\*(REQ-[A-Z]+-[0-9]{3}|ARCH-[0-9]{3}|IPC-[0-9]{3}|COMP-[0-9]{3}|STYLE-[A-Z]+-[0-9]{3})\*\*' "$STATUS_FILE" \
  | grep -Eo '(REQ-[A-Z]+-[0-9]{3}|ARCH-[0-9]{3}|IPC-[0-9]{3}|COMP-[0-9]{3}|STYLE-[A-Z]+-[0-9]{3})' | sort -u)"

MISSING_IN_STATUS="$(comm -23 <(printf '%s\n' "$SPEC_IDS") <(printf '%s\n' "$STATUS_IDS"))"
ORPHANED_IN_STATUS="$(comm -13 <(printf '%s\n' "$SPEC_IDS") <(printf '%s\n' "$STATUS_IDS"))"

EXIT_CODE=0
if [[ -n "$MISSING_IN_STATUS" ]]; then
  echo "ERROR: IDs defined in specs but missing from STATUS.md:" >&2
  printf '  - %s\n' $MISSING_IN_STATUS >&2
  EXIT_CODE=1
fi

if [[ -n "$ORPHANED_IN_STATUS" ]]; then
  echo "ERROR: IDs present in STATUS.md but not found in any spec file:" >&2
  printf '  - %s\n' $ORPHANED_IN_STATUS >&2
  EXIT_CODE=1
fi

echo "=== STATUS.md Rollup Summary ==="
printf "%-14s %6s %6s %6s %6s\n" "Prefix" "Total" "[x]" "[~]" "[ ]"
printf "%-14s %6s %6s %6s %6s\n" "--------------" "------" "------" "------" "------"

PREFIXES=(
  "REQ-SYS-"
  "REQ-SIM-"
  "REQ-NET-"
  "REQ-EDIT-"
  "REQ-REND-"
  "REQ-UI-"
  "REQ-STOR-"
  "REQ-COMP-"
  "ARCH-"
  "IPC-"
  "COMP-"
  "STYLE-"
)

TOTAL_ALL=0
DONE_ALL=0
PROG_ALL=0
TODO_ALL=0

for prefix in "${PREFIXES[@]}"; do
  rows="$(grep -E "^\| \`\[[ x~]\]\` \| \*\*${prefix}[A-Z0-9-]*\*\*" "$STATUS_FILE" || true)"
  if [[ -z "$rows" ]]; then
    total=0; done_c=0; prog_c=0; todo_c=0
  else
    total="$(printf '%s\n' "$rows" | wc -l | tr -d ' ')"
    done_c="$(printf '%s\n' "$rows" | grep -c '^| `\[x\]`' || true)"
    prog_c="$(printf '%s\n' "$rows" | grep -c '^| `\[~\]`' || true)"
    todo_c="$(printf '%s\n' "$rows" | grep -c '^| `\[ \]`' || true)"
  fi
  TOTAL_ALL=$((TOTAL_ALL + total))
  DONE_ALL=$((DONE_ALL + done_c))
  PROG_ALL=$((PROG_ALL + prog_c))
  TODO_ALL=$((TODO_ALL + todo_c))
  printf "%-14s %6d %6d %6d %6d\n" "${prefix}*" "$total" "$done_c" "$prog_c" "$todo_c"
done

printf "%-14s %6s %6s %6s %6s\n" "--------------" "------" "------" "------" "------"
printf "%-14s %6d %6d %6d %6d\n" "TOTAL" "$TOTAL_ALL" "$DONE_ALL" "$PROG_ALL" "$TODO_ALL"

if [[ "$EXIT_CODE" -eq 0 ]]; then
  echo "OK: 100% parity between spec IDs and STATUS.md ($TOTAL_ALL tracked items)."
fi

exit "$EXIT_CODE"
