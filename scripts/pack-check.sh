#!/usr/bin/env bash
# Usage: pack-check.sh   (run in the repo root)
# Packs the package, installs the tarball into an empty temporary folder and runs the installed
# `factree --help`. Fails unless it prints a line starting `Usage: npx factree`. Leaves nothing in the repo.
set -euo pipefail
tmp=$(mktemp -d "${TMPDIR:-/tmp}/pack-check.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
npm pack --silent --pack-destination "$tmp" >/dev/null
tgz=$(ls "$tmp"/*.tgz)
mkdir "$tmp/install"
npm install --silent --no-audit --no-fund --prefix "$tmp/install" "$tgz"
out=$("$tmp/install/node_modules/.bin/factree" --help 2>&1) || true
if ! grep -q '^Usage: npx factree' <<<"$out"; then
  echo "the packed factree --help did not print a line starting 'Usage: npx factree'; it printed:"
  echo "$out"
  exit 1
fi
exit 0
