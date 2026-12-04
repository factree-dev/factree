#!/usr/bin/env bash
# Usage: release-version.sh <tag>   (run in the repo root)
# Fails unless <tag> is "v" followed by package.json's version, so a release publishes only the version it names.
if [ -z "${1:-}" ]; then echo "usage: release-version.sh <tag>" >&2; exit 2; fi
tag=$1
v=$(node -p "require('./package.json').version") || exit 2
if [ "$tag" != "v$v" ]; then echo "tag $tag does not match package.json version $v"; exit 1; fi
exit 0
