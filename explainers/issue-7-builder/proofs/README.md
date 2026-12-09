# Ledger proofs

`Ledger.lean` is a model of `lib/ledger.mjs`, the spending ledger, checked by Lean 4 (core Lean, no Mathlib).
It has no `sorry`, no `admit` and no axioms of its own. `#print axioms` shows only Lean's standard three
(`propext`, `Classical.choice`, `Quot.sound`).

Build it with `npm run proofs`, or `cd proofs && lake build`. Lean isn't on PATH on this laptop, so run
`export PATH=~/.elan/bin:$PATH` first.

## What the model is

- **State:** the clock, the reservations (key, payer, person, network, Eastern day, reserved amount, state,
  started flag, expiry time, actual amount), and a reserved counter and a settled counter for every cap row
  (total, day, network per day, person).
- **Operations:** `reserve`, `markStarted`, `settle`, `release`, `expireStale`, plus `tick` (the clock moving).
  Each one follows the fixed code (commit 62e0420, Dec 8):
  - **`reserve`:** expires stale rows first, then refuses a duplicate key. After that come the four conditional
    checks in the code's order (total, day, network, person), each `reserved + settled + amount <= limit`.
    Site-paid reservations skip the network and person checks. A refusal rolls the whole thing back,
    expiry included.
  - **`expireStale` (and the first step of `reserve`):** a reservation expires only if it's still pending,
    was never started, and `expires_at < now`. `expires_at` is `created + 3 minutes`, and the comparison is
    strict: at exactly 3:00 it's still live, at 3:00.001 it expires.
  - **`markStarted`:** sets the started flag only on a pending reservation that still holds its room (already
    started, or `expires_at >= now`). An expired or expirable, released or settled one is refused and nothing
    changes (`canStart` in the Lean file).
  - **`settle`:** works only on a pending reservation. It charges the amount clamped to the reserve
    (`LEAST(micros, actual)`) and gives the reserve back. On an expired, released or settled one it's a no-op.
  - **`release`:** a started reservation settles at its full reserve (through `settle`, so only if it's still
    pending). An unstarted pending one gives its reserve back. Anything else is a no-op.

## What's proved

| Theorem | In plain English |
|---|---|
| `safety` | In every reachable state, every cap row's reserved plus settled is at most its limit. No caller rule. |
| `settled_le_reserved` | In every reachable state, no settled reservation recorded more than it reserved. No caller rule. |
| `settle_clamped` | One `settle` call charges at most the reservation's reserve, whatever amount it's handed. |
| `settle_only_pending` | `settle` on an expired, released or settled reservation changes nothing. |
| `markStarted_refuses` | `markStarted` on a reservation that isn't pending, or is past its expiry, changes nothing and returns false. |
| `started_never_released_or_expired` | Whatever single operation runs, a started reservation stays started, and doesn't become released or expired unless it already was. |
| `refused_unchanged` | A refused `reserve` returns exactly the state it started from. |
| `release_started_charges_reserve` | Releasing a started reservation charges exactly its reserve, never a caller-supplied amount. |
| `settle_once` | Settling an already settled reservation changes nothing. |
| `late_settle_of_expired_is_noop` | The old late-settle counterexample trace: the late settle is refused, total stays at 1000 on the 1000 cap, the stale reservation stays expired. |
| `markStarted_after_expiry_refused` | The old `lib/jobs.mjs` counterexample trace: `markStarted` on the expired reservation returns false, the following `release` is a no-op, total stays at 1000. |
| `settle_above_reserve_clamped` | The old over-settle trace: settling 5000 against a 100 reserve charges 100. |

"Reachable" means you can get there from an empty ledger through any sequence of operations, with any
arguments. There's no caller assumption any more. Each real operation is atomic, so any interleaving of
concurrent requests is one of those sequences. `#print axioms Ledger.safety` (at the end of `Ledger.lean`, shown
on every build) lists only `propext`, `Classical.choice` and `Quot.sound`.

## History: the caller rule and the bug it hid

Before Dec 8, `safety` and `settled_le_reserved` needed a caller rule (`Good`): never settle a pending
reservation above its reserve, and never charge an expired one. The code didn't enforce it, and the Lean model
proved three counterexamples. A stale 600 reserve that a second reserve expired could still settle late at 600,
leaving 1600 on a 1000 cap. `markStarted` accepted an expired reservation, so `release` then charged it the full
reserve by the same path (the one `lib/jobs.mjs` uses). And `settle` recorded whatever it was handed.

Commit 62e0420 fixed `lib/ledger.mjs` so the ledger enforces both halves itself, and `lib/jobs.mjs` never sends a
request whose start was refused (`test/late-start.test.mjs`). The Lean model now has the fixed operations, `Good`
is gone, and the three counterexamples are theorems that the fixed operations refuse, no-op or clamp on those
traces. `test/ledger-model.test.mjs` checks every cap on the real database after every step of every trace, also
with no caller rule.

## What the model assumes

- **Atomic operations.** Each operation is one atomic step. The real database's transactions and guarded
  single-statement UPDATEs provide that atomicity. `release` is a read followed by a transaction in the code.
  The model treats it as one step, which is sound because the code's UPDATE re-checks `state = 'reserved'`
  and `started IS NULL`.
- **The rest of the database behaves as declared.** Postgres does what the SQL says, including the
  idempotency key's UNIQUE constraint.
- **Simplified values.** Keys, people, networks and days are numbers in Lean and strings in JS. A null
  person or network is `'unknown'`, as in the code. The Eastern day can be any function of the clock.
- **Invalid input never reaches the model.** The model never sees input that the code rejects by throwing
  (negative or non-numeric amounts, a bad payer).

## What is NOT proved

- That the Lean model equals the JS code. That link is tested, not proved: `test/ledger-model.test.mjs` runs
  300 random traces (1 to 60 operations, amounts on cap boundaries, clock jumps onto the 3-minute boundary)
  against the real ledger on PGlite and a JS port of this model, and requires identical results, cap rows,
  totals and reservation rows after every step.
- Real Postgres concurrency (isolation level, retries, the duplicate-key race returning `23505`), PGlite
  versus the deployed Netlify database, and clock skew between servers.
- Anything about `totals()` or `personRemaining()` beyond the property test's comparison.
- That `lib/jobs.mjs` handles a refused `markStarted` correctly (never sends the request). That's tested in
  `test/late-start.test.mjs`, not proved; the ledger itself can't be pushed past a cap either way.
