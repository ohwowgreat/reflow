#!/bin/sh
# Double-click to try Reflow's AI on a made-up course, on a Mac.
# It asks for a Claude key, and again before it spends anything.
cd "$(dirname "$0")/.." || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo
  echo "  This needs Node, which is not on this computer yet."
  echo "  Install it from https://nodejs.org, then double-click Run the trial again."
  echo
  exit 1
fi
exec node trial/run.mjs
