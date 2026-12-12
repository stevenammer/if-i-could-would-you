#!/bin/bash
set -eu
cd "$HOME/issue7-recovery/ship/explainers/issue-7-builder"
out="$HOME/issue7-recovery/receipts"
test "$(git rev-parse HEAD)" = "$(cat "$out/final-target")"
test -z "$(git status --porcelain)"
env -i PATH="$PATH" HOME="$HOME" LANG=C.UTF-8 DOCKER_TESTS=1 I7_OPENHANDS_TEST_IMAGE=i7-openhands:1.44.0-portable npm test > "$out/ship-suite.log" 2>&1 || { grep '^not ok' "$out/ship-suite.log"; exit 1; }
tail -9 "$out/ship-suite.log"
