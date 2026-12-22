#!/usr/bin/env bash
# Runs every browser test in tests/ and prints a summary.
#
#   tests/run-all.sh                 (from anywhere; serves the repo on $PORT if nothing is there)
#
# PORT (default 8765) picks the server's port. A test that needs something
# special is skipped with a note unless it's set:
#   tutor-mac.mjs  needs BRIDGE=/path/to/yaver/bridge/yaver-bridge.mjs
# A test that exits with 2 is counted as skipped (that's how tests say "set X first").
# CHROMIUM, THREE_DIR and DEPS default to the cloud container's copies when they exist.
set -u
cd "$(dirname "$0")/.."

PORT="${PORT:-8765}"
export PORT BASE="${BASE:-http://localhost:$PORT}"
[ -z "${CHROMIUM:-}" ] && [ -x /opt/pw-browsers/chromium ] && export CHROMIUM=/opt/pw-browsers/chromium
[ -z "${THREE_DIR:-}" ] && [ -d /tmp/deps/node_modules/three ] && export THREE_DIR=/tmp/deps/node_modules/three
[ -z "${DEPS:-}" ] && [ -d /tmp/deps/node_modules ] && export DEPS=/tmp/deps/node_modules
export NODE_PATH="${NODE_PATH:-$(npm root -g 2>/dev/null)}"

SERVER_PID=""
if ! curl -s -o /dev/null --max-time 2 "$BASE/"; then
  echo "Serving the repo on port $PORT"
  python3 -m http.server "$PORT" >/dev/null 2>&1 &
  SERVER_PID=$!
  trap '[ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null' EXIT
  for _ in $(seq 1 20); do curl -s -o /dev/null --max-time 1 "$BASE/" && break; sleep 0.25; done
fi

declare -a PASSED=() FAILED=() SKIPPED=()
for t in tests/*.mjs; do
  name=$(basename "$t")
  if [ "$name" = "tutor-mac.mjs" ] && [ -z "${BRIDGE:-}" ]; then
    SKIPPED+=("$name (set BRIDGE to yaver/bridge/yaver-bridge.mjs)"); continue
  fi
  echo; echo "=== $name"
  start=$SECONDS
  timeout "${TEST_TIMEOUT:-300}" node "$t"
  code=$?
  took=$((SECONDS - start))
  case $code in
    0) PASSED+=("$name (${took}s)") ;;
    2) SKIPPED+=("$name (exit 2: needs setup, see its header)") ;;
    124) FAILED+=("$name (timed out after ${took}s)") ;;
    *) FAILED+=("$name (exit $code, ${took}s)") ;;
  esac
done

echo; echo "===== Summary ====="
for n in "${PASSED[@]+"${PASSED[@]}"}"; do echo "PASS $n"; done
for n in "${SKIPPED[@]+"${SKIPPED[@]}"}"; do echo "SKIP $n"; done
for n in "${FAILED[@]+"${FAILED[@]}"}"; do echo "FAIL $n"; done
echo "${#PASSED[@]} passed, ${#SKIPPED[@]} skipped, ${#FAILED[@]} failed"
[ ${#FAILED[@]} -eq 0 ]
