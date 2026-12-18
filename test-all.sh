#!/bin/bash
# Run Manuscript Studio tests.
#
# Usage:
#   ./test-all.sh           # run everything: Go unit tests + all JS tests
#   ./test-all.sh fast      # Go unit tests + fast JS subset (~2.5 min)
#   ./test-all.sh slow      # Go unit tests + slow JS subset (~7 min)
#   ./test-all.sh js-only   # all JS tests, skip Go (server must be running)
#
# Assumes a dev server on http://localhost:5001 (start with `make dev`).
# When adding a new tests/*.js file, classify it below as fast or slow.

set -u

# Each list is the basename (no .js). test-utils.js is the shared helper and
# is never run as a test.
#
# fast = consistently ≤15s wall time on a warm dev box.
# slow = >15s, typically because of multi-stage browser flows or layouts that
#        require waiting on hover-out timeouts and animation settles.
FAST_TESTS=(
  test-one-csrf-source
  test-one-shell-bridge
  test-render-html-units
  test-one-transport
  test-page-scripts
  test-tabs-units
  test-command-corpus-units
  test-emdash-glue-units
  test-search-units
  test-search
  test-carry-breaks-units
  test-copy-selection-units
  test-note-events-units
  test-no-new-sleeps
  test-release-notes
  test-one-escaper
  test-one-selection
  test-outline-units
  test-history-colours-units
  test-suggestion-store-units
  test-stats-model-units
  test-http-units
  test-api-tokens
  test-chrome-rows
  test-pad-block-notes
  test-note-picker-pad
  test-note-attach-margin
  test-tabs
  test-split-pane
  test-manuscript-normalize
  test-signup-invites
  test-sketch-from-selection
  test-points-grid
  test-points-grid-units
  test-note-placements
  test-mobile-modal-scroll
  test-daily-tasks
  test-settings
  test-wordcount
  test-rainbow-slice
  test-never-mind-focus
  test-tag-api
  test-xss-annotation
  circle-alignment-test
  test-complete-annotation
  test-typing-race-on-create
  test-autofocus-on-select
  multi-note-ui-test
  test-priority-flag
  test-trash-deletion
  test-suggestion-stale-guard
  test-suggestion-modal-fixes
  test-suggest-modal-commands
  test-structural-suggestion
  test-annotation-note-fixes
  test-placeholder-parse
  test-placeholder
  test-region-resolver
  test-home
  test-login-form
  test-anchor-glyph
  test-anchor-inline
  test-canonicalize
  test-canon-render-pipeline
  test-cheatsheet
  test-remember-at
  test-home-free-note
  test-boards
  test-note-manuscript-name
  test-note-modal
  test-mantras
  test-uncreated-defaults
  test-mobile-range
  test-responsive-layout
  test-mobile-notes-stack
  test-tag-autocomplete
  test-mobile-scale-affordances
  test-sketch-navigate
  test-sketch-restore
  test-sketch-editor
  test-sketch-sibling-refresh
  test-sketch-no-scroll-jump
  test-scratchpad-notes
  test-stats-pane
  # CODE_REVIEW_AUG_2026 coverage — unit batteries
  test-command-units
  test-text-markers-units
  test-diff-units
  test-attention-units
  test-render-units
  test-attention
  test-zone-units
  test-quality
  test-footnotes
  test-view-toggles
  test-copy-selection
  test-emdash-glue
  test-daily-pins
  test-daily-points
  test-note-layout
  test-uncreated-type
  test-insert-plus
  test-select-stack
  test-range-float
  test-note-hide
  test-sketch-note-derive
  test-sketch-note-type-color
  test-note-defaults
  test-note-default-units
  test-stats-live
  test-stats-more
  test-shared-icons
  test-material-points
  test-note-nav
  test-modal-layout-flip
  test-editor-core-units
  test-region-replaceplan-units
  test-edit-pane-units
)

SLOW_TESTS=(
  test-multiuser-roles
  test-pointer-no-text
  test-points-private
  test-task-types-admin
  test-overlay-in-pane
  test-pagination-pins
  test-inline-spaces
  test-suggestion-modal-contract
  test-paged-styles
  test-note-modal-close-save
  test-note-live-updates
  test-note-controller
  test-render-golden
  test-login-errors
  test-load-error
  test-render-passes
  test-margin-bars
  test-pad-revision-conflict
  test-suggestion-failures
  test-render-leaves-editors
  test-pad-held-selection
  test-note-save-failures
  test-pad-close-guard
  test-manuscript-lifecycle
  test-anchor-gutter
  test-canonize-compose
  test-editor-shortcuts
  test-landing-note-deeplink-scroll
  test-note-delete-restores-text
  test-note-manuscript-link
  test-noteref-survives-edits
  test-range-delete
  test-save-resilience
  test-session-guard
  test-sketch-rail-compare
  test-sketch-caret
  test-sketch-edit-scroll
  test-sketch-edit-anchor
  test-sketch-leading-indent
  test-sketch-save-race
  test-suggest-edit-pane
  test-trailing-sketch-caret
  test-scratchpad-canonize
  test-history-bars
  test-write-forwarding
  test-suggested-edits
  test-suggestion-scroll
  test-push-suggestions
  test-sketch-place-push
  verify-fixes
  test-delete-and-recreate
  test-note-and-tags
  verify-rainbow-bars-update
  sticky-note-features
  test-tags-ui
  test-tags-comprehensive
  test-scrollable-notes
  ui-integration
  spacing-invariants-test
  test-inline-tag-input
  # CODE_REVIEW_AUG_2026 coverage — e2e batteries
  test-render-lifecycle-e2e
  test-suggestion-modal-e2e
  test-pagedjs-contract
  test-range-delete-e2e
  test-doc-save-machine
  test-sketchview-e2e
  test-pad-notes-e2e
  test-pad-toolbar-e2e
  test-scroll-holds
  test-pad-modal-lifecycle
  test-import-scratchpad-e2e
  # PENDING-FIX ledgers: exit 0 by design until the fix phase flips them
  test-render-pending-fixes
  test-editor-pending-fixes
)

# Tests that are NOT parallel-safe: order-sensitive fixtures or focus
# contention in the shared Chromium. They run ONE AT A TIME (worker 1)
# after the parallel pool drains, in every mode. Classify here only as a
# last resort — prefer fixing the test's isolation.
SERIAL_TESTS=(
  test-scratchpad-manuscript-link
  test-session-expiry-redirect
  test-legacy-note-doc
  test-home-notes
  test-scratchpad-note-tags
  test-tag-authz
)

mode="${1:-all}"
case "$mode" in
  fast)    js_tests=("${FAST_TESTS[@]}");          run_go=1 ;;
  slow)    js_tests=("${SLOW_TESTS[@]}");          run_go=1 ;;
  all)     js_tests=("${FAST_TESTS[@]}" "${SLOW_TESTS[@]}"); run_go=1 ;;
  js-only) js_tests=("${FAST_TESTS[@]}" "${SLOW_TESTS[@]}"); run_go=0 ;;
  *)
    echo "Unknown mode: $mode"
    echo "Usage: $0 [fast|slow|all|js-only]"
    exit 2
    ;;
esac

# Parallel workers (per-worker fixture manuscripts + users — see
# tests/test-utils.js and tests/provision-workers.sh). MS_TEST_WORKERS=1
# gives the old sequential behavior. Default sized for the 24-core dev
# box; each test holds one Firefox page against the shared browser.
WORKERS="${MS_TEST_WORKERS:-8}"

echo "========================================"
echo "Manuscript Studio Test Suite ($mode, ${WORKERS} workers)"
echo "========================================"
echo ""

MS_PORT="${MS_TEST_PORT:-5001}"
if ! curl -s "http://localhost:${MS_PORT}/health" > /dev/null 2>&1; then
  echo "❌ ERROR: Server not running on http://localhost:${MS_PORT}"
  echo "   Start it with: make dev   (or: make dev-install)"
  exit 1
fi

if [ "$run_go" -eq 1 ]; then
  echo "1. Running Go unit tests..."
  echo "----------------------------"
  # gofmt is the format (vendored segman excepted): an unformatted file fails.
  unformatted=$(gofmt -l $(git ls-files '*.go' | grep -v '^internal/segman/'))
  if [ -n "$unformatted" ]; then echo "❌ not gofmt'd:"; echo "$unformatted"; exit 1; fi
  go test ./... || { echo "❌ Unit tests failed"; exit 1; }
  echo "✓ Unit tests passed"
  echo ""
fi

# Sanity check: every entry exists on disk.
for name in "${js_tests[@]}" "${SERIAL_TESTS[@]}"; do
  if [ ! -f "tests/${name}.js" ]; then
    echo "❌ Missing test file: tests/${name}.js (referenced in test-all.sh)"
    exit 1
  fi
done

# Sanity check: every tests/*.js (other than shared infra) is classified.
declare -A classified
for name in "${FAST_TESTS[@]}" "${SLOW_TESTS[@]}" "${SERIAL_TESTS[@]}"; do classified[$name]=1; done
for f in tests/*.js; do
  name=$(basename "$f" .js)
  case "$name" in test-utils|pw-server|pw-shared|reset-fixture) continue ;; esac
  if [ -z "${classified[$name]:-}" ]; then
    echo "❌ tests/${name}.js is not classified as fast or slow in test-all.sh"
    exit 1
  fi
done

# Sanity check: no new second-plus unconditional sleeps — wait on a
# condition instead (test-utils.waitForPagination & friends). Grandfathered
# offenders live in tests/.sleep-allowlist (one "file:count" per line).
sleep_fail=0
while IFS= read -r f; do
  n=$(grep -cE "waitForTimeout\(\s*[0-9]{4,}" "$f" || true)
  [ "$n" -eq 0 ] && continue
  allowed=$(grep -E "^$(basename "$f"):" tests/.sleep-allowlist 2>/dev/null | cut -d: -f2)
  if [ -z "$allowed" ] || [ "$n" -gt "$allowed" ]; then
    echo "❌ $(basename "$f") has $n waitForTimeout(>=1000ms) calls (allowlisted: ${allowed:-0})."
    echo "   Wait on a condition instead (waitForPagination / waitForSelector / waitForFunction)."
    sleep_fail=1
  fi
done < <(ls tests/*.js | grep -v test-utils)
[ "$sleep_fail" -eq 1 ] && exit 1

echo "2. Preparing fixtures + shared browser..."
echo "-----------------------------"
bash tests/provision-workers.sh "$WORKERS" || { echo "❌ worker provisioning failed"; exit 1; }

WS_FILE=$(mktemp)
node tests/pw-server.js > "$WS_FILE" &
PW_PID=$!
trap 'kill $PW_PID 2>/dev/null' EXIT
for i in $(seq 1 50); do
  grep -q "^ws" "$WS_FILE" && break
  sleep 0.2
done
export MS_TEST_WS=$(head -1 "$WS_FILE")
export NODE_OPTIONS="--require $PWD/tests/pw-shared.js${NODE_OPTIONS:+ $NODE_OPTIONS}"
if [ -z "$MS_TEST_WS" ]; then
  echo "❌ shared browser failed to start"; exit 1
fi

# Nuclear reset once per worker, in parallel.
RESET_LOGS=$(mktemp -d)
reset_pids=()
for w in $(seq 1 "$WORKERS"); do
  MS_TEST_WORKER=$w node tests/reset-fixture.js > "$RESET_LOGS/w$w.log" 2>&1 &
  reset_pids+=($!)
done
for i in "${!reset_pids[@]}"; do
  if ! wait "${reset_pids[$i]}"; then
    echo "❌ fixture reset failed (worker $((i + 1))):"
    sed 's/^/    /' "$RESET_LOGS/w$((i + 1)).log"
    exit 1
  fi
done
echo "  fixtures reset (${WORKERS} workers)"
echo ""

echo "3. Running JS test scripts (${#js_tests[@]} files, ${WORKERS} workers)..."
echo "-----------------------------"

RUNDIR=$(mktemp -d)
suite_start=$(date +%s)

run_worker() {
  local w=$1; shift
  local names=("$@")
  for name in "${names[@]}"; do
    local start end status
    start=$(date +%s)
    if MS_TEST_WORKER=$w timeout 180 node "tests/${name}.js" > "$RUNDIR/${name}.log" 2>&1; then
      status=pass
    else
      status=fail
    fi
    end=$(date +%s)
    echo "${name}|${status}|$((end-start))|${w}" >> "$RUNDIR/results"
    echo "  [w${w}] ${status}: ${name} ($((end-start))s)"
  done
}

# Event-driven work queue: idle workers pull the next test the moment they
# finish one (flock guards the queue cursor), so no worker sits idle while
# another drains a straggler bucket. Longest-first ordering (durations from
# tests/.test-durations, refreshed every run) keeps the slowest tests off
# the tail of the schedule.
QUEUE="$RUNDIR/queue"
if [ -f tests/.test-durations ]; then
  for name in "${js_tests[@]}"; do
    d=$(grep -m1 "^${name}:" tests/.test-durations | cut -d: -f2)
    printf '%04d %s\n' "${d:-9999}" "$name"
  done | sort -rn | cut -d' ' -f2 > "$QUEUE"
else
  printf '%s\n' "${js_tests[@]}" > "$QUEUE"
fi
echo 0 > "$RUNDIR/cursor"

pull_next() {
  (
    flock 9
    local i total
    i=$(cat "$RUNDIR/cursor")
    total=$(wc -l < "$QUEUE")
    if [ "$i" -ge "$total" ]; then return 1; fi
    echo $((i + 1)) > "$RUNDIR/cursor"
    sed -n "$((i + 1))p" "$QUEUE"
  ) 9>"$RUNDIR/queue.lock"
}

queue_worker() {
  local w=$1 name
  while name=$(pull_next); do
    run_worker "$w" "$name"
  done
}

worker_pids=()
for w in $(seq 1 "$WORKERS"); do
  queue_worker "$w" &
  worker_pids+=($!)
done
for p in "${worker_pids[@]}"; do wait "$p"; done

# Serial phase: the parallel-unsafe stragglers, one at a time on worker 1.
echo "  --- serial phase (${#SERIAL_TESTS[@]} tests) ---"
run_worker 1 "${SERIAL_TESTS[@]}"
js_tests+=("${SERIAL_TESTS[@]}")

suite_end=$(date +%s)

# Refresh the duration hints that order the next run's queue (longest first).
sort -t'|' -k1,1 -u "$RUNDIR/results" | awk -F'|' '{print $1 ":" $3}' > tests/.test-durations

passed=()
failed=()
for name in "${js_tests[@]}"; do
  line=$(grep "^${name}|" "$RUNDIR/results" || true)
  if [ -z "$line" ]; then failed+=("$name"); continue; fi
  if [ "$(echo "$line" | cut -d'|' -f2)" = "pass" ]; then
    passed+=("$name")
  else
    failed+=("$name")
  fi
done

echo ""
echo "========================================"
echo "Summary: ${#passed[@]} passed, ${#failed[@]} failed ($((suite_end-suite_start))s total, ${WORKERS} workers)"
echo "========================================"

if [ ${#failed[@]} -gt 0 ]; then
  echo ""
  echo "Failed tests:"
  for n in "${failed[@]}"; do
    echo "  - $n"
    tail -12 "$RUNDIR/${n}.log" 2>/dev/null | sed 's/^/      /'
  done
  exit 1
fi

echo ""
echo "✅ ALL TESTS PASSED!"
