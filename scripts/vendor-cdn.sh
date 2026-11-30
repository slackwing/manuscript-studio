#!/usr/bin/env bash
#
# Vendor the browser libraries the pages used to load from public CDNs at
# runtime (Paged.js, smartquotes): the app then depends on no third party
# to render the book, and a CDN cannot swap the code under it. Copies are
# never edited — bump a version below and re-run.
#
# Usage: scripts/vendor-cdn.sh
set -euo pipefail
cd "$(dirname "$0")/.."

DEST=web/js/vendor
declare -A FILES=(
  [paged.polyfill.js]="https://unpkg.com/pagedjs@0.4.3/dist/paged.polyfill.js"
  [smartquotes.min.js]="https://cdnjs.cloudflare.com/ajax/libs/smartquotes/2.3.2/smartquotes.min.js"
)

{
  echo "Browser libs once loaded from CDNs at runtime (ms2, Phase 4)."
  echo
  for name in $(printf '%s\n' "${!FILES[@]}" | sort); do
    url=${FILES[$name]}
    curl -fsSL "$url" -o "$DEST/$name"
    echo "$name"
    echo "  source: $url"
    echo "  sha256: $(sha256sum "$DEST/$name" | cut -d' ' -f1)"
    echo "  vendored: $(date +%F)"
    echo
  done
  echo "DO NOT EDIT — bump the version in scripts/vendor-cdn.sh and re-run (AGENTS.md N8)."
} > "$DEST/CDN_UPSTREAM"
echo "vendored into $DEST (see $DEST/CDN_UPSTREAM)"
