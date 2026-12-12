#!/bin/bash
set -eu
cd "$HOME/issue7-recovery/ship/explainers/issue-7-builder"
out="$HOME/issue7-recovery/receipts"
for run in observation keepalive standalone; do
 opts=()
 if [ "$run" != standalone ]; then opts+=(--require "$HOME/issue7-recovery/infra/diagnose-gw.cjs"); fi
 if [ "$run" = keepalive ]; then opts+=(--require "$HOME/issue7-recovery/infra/mock-server-life.cjs"); fi
 env -i HOME="$HOME" PATH="$PATH" DOCKER_TESTS=1 I7_OPENHANDS_TEST_IMAGE=i7-openhands:1.44.0-portable node "${opts[@]}" --test test/gateway-upstream.test.mjs > "$out/gateway-$run.log" 2>&1 || true
 grep -E 'request:error|ok 4|# fail' "$out/gateway-$run.log"
done
