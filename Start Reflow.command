#!/bin/sh
# Double-click to start Reflow on a Mac. It opens in your browser.
# Keep the window that appears open while you use it.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo
  echo "  Reflow needs Node, which is not on this computer yet."
  echo "  Install it from https://nodejs.org, then double-click Start Reflow again."
  echo
  exit 1
fi
exec node start.mjs
