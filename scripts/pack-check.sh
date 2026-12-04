#!/usr/bin/env bash
# Usage: pack-check.sh   (run in the repo root)
# Packs the package, installs the tarball into a new empty folder and runs the installed
# `factree --help`. Fails unless it prints a line starting `Usage: npx factree`. Leaves nothing behind.
set -euo pipefail
tmp=$(mktemp -d "${TMPDIR:-/tmp}/pack-check.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
npm pack --pack-destination "$tmp" >&2
tgz=$(ls "$tmp"/*.tgz)
mkdir "$tmp/app"
npm install --prefix "$tmp/app" --no-audit --no-fund "$tgz" >&2
out=$("$tmp/app/node_modules/.bin/factree" --help 2>&1) || true
if printf '%s\n' "$out" | grep -q '^Usage: npx factree'; then exit 0; fi
echo "the packed factree --help did not print a line starting 'Usage: npx factree'; it printed:"
printf '%s\n' "$out"
exit 1
