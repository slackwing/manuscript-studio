#!/usr/bin/env bash
#
# Vendor segman from github.com/slackwing/segman into manuscript-studio.
#
# Usage:
#   scripts/vendor-segman.sh                       # re-vendor the stamped ref (internal/segman/UPSTREAM)
#   scripts/vendor-segman.sh --ref=v2.11.0         # move to another tag
#   scripts/vendor-segman.sh --source=/some/clone
#
# Layout it produces:
#   internal/segman/segman.go        # vendored Go library (package segman)
#   internal/segman/UPSTREAM         # provenance stamp
#
# Notes:
#   - Run bare, it re-vendors what UPSTREAM names — never a different
#     version: the segmenter version is part of every sentence id, and the
#     server re-segments every manuscript when it changes. Moving versions is
#     always an explicit --ref (a tag, not `main`).
#   - segman.Version is a const baked into segman.go at the upstream's build
#     time; we don't need a separate VERSION.json in this repo.
#   - We don't vendor the JS segman: manuscript-studio segments server-side
#     only (the browser receives pre-segmented sentences from the API).
#   - go build ./... runs after the copy to catch any breakage immediately.

set -euo pipefail

STAMP="$(dirname "$0")/../internal/segman/UPSTREAM"
REF="$(sed -n 's/^ref:[[:space:]]*//p' "$STAMP" 2>/dev/null | head -1)"
SOURCE="$HOME/src/segman"
for arg in "$@"; do
    case "$arg" in
        --ref=*)    REF="${arg#--ref=}" ;;
        --source=*) SOURCE="${arg#--source=}" ;;
        *) echo "unknown arg: $arg"; exit 2 ;;
    esac
done
if [ -z "$REF" ]; then
    echo "no ref: $STAMP has none — pass --ref=vX.Y.Z" >&2
    exit 2
fi

if [ ! -d "$SOURCE/.git" ]; then
    echo "vendor-segman: $SOURCE is not a git clone" >&2
    exit 1
fi

REPO_ROOT=$(git rev-parse --show-toplevel)
cd "$REPO_ROOT"

echo "== Vendoring segman from $SOURCE @ $REF =="

git -C "$SOURCE" fetch --quiet --tags origin
git -C "$SOURCE" checkout --quiet "$REF"

UPSTREAM_SHA=$(git -C "$SOURCE" rev-parse --short HEAD)
NOW=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

if [ ! -f "$SOURCE/go/segman.go" ]; then
    echo "vendor-segman: missing $SOURCE/go/segman.go" >&2
    exit 1
fi

mkdir -p internal/segman
rm -f internal/segman/segman.go

cp "$SOURCE/go/segman.go" internal/segman/segman.go

cat > internal/segman/UPSTREAM <<EOF
source: github.com/slackwing/segman
ref:    $REF
sha:    $UPSTREAM_SHA
at:     $NOW
EOF

echo "  copied internal/segman/segman.go"
echo "  stamped internal/segman/UPSTREAM (@ $UPSTREAM_SHA)"

echo "== Verifying build =="
go build ./... >/dev/null

echo "== Done. =="
echo "Vendored segman from $REF (sha $UPSTREAM_SHA)"
echo "Review: git diff internal/segman"
