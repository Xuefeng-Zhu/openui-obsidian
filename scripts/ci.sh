#!/usr/bin/env bash
set -euo pipefail

# Stream both channels to the job log and preserve a failing step's status.
log=$(mktemp)
trap 'rm -f "$log"' EXIT
bash -eo pipefail "$1" 2>&1 | tee "$log"

# Some tools report errors without setting a failing exit code.
if grep -Ei '(^|[[:space:]])(script )?error:' "$log" >/dev/null; then
  exit 1
fi
