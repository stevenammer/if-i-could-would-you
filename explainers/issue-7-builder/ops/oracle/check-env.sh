#!/bin/sh
# Installed as /opt/i7-worker/bin/check-env (ExecStartPre): the worker doesn't start until worker.env is filled in.
# Prints only variable names, never values.
set -eu
f=/etc/i7-worker/worker.env
missing=$(grep -E '^[A-Z0-9_]+=.*REPLACE_ME' "$f" | cut -d= -f1 | tr '\n' ' ' || true)
if [ -n "$missing" ]; then echo "i7-worker: fill in $f first: $missing" >&2; exit 1; fi
for v in I7_WORKER_DATABASE_URL I7_SECRET GIFT_ORIGIN ENGINE VERTEX_API_KEY; do
  grep -qE "^$v=.+" "$f" || { echo "i7-worker: $v is missing from $f" >&2; exit 1; }
done
