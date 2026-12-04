#!/usr/bin/env bash
# Usage: release-version.sh <tag>   (run in the repo root)
# Fails when <tag> is not "v" followed by package.json's version, so a release cannot publish a
# version other than the one its tag names.
[ -n "$1" ] || { echo "usage: release-version.sh <tag>" >&2; exit 2; }
tag=$1
version=$(node -p "require('./package.json').version") || exit 2
if [ "$tag" != "v$version" ]; then echo "tag $tag does not match package.json version $version"; exit 1; fi
exit 0
