# Issue 7 independent release checks

These results describe the recovered Muse tree at 54cd6fc, before integration. The integration report controls release disposition. All runs used isolated copies, the real migrations in PGlite, synthetic visitors, in-process requests, fake providers and no paid calls. Check the independent PostgreSQL, Docker, full suite and browser receipts separately.

## Four implementation findings

1. Both browser approval calls omit the hash of the plan shown. After a second tab changed it, the browser-shaped request approved that unseen edit (201) and enqueued a build (202). Supplying the reviewed hash got 409. Bind both UI requests to the displayed project snapshot. The existing API test supplies fields the UI omitted.
2. Two fix approvals were issued while version 1 was current. The first produced version 2. The second still queued a fix against version 2 despite its source_version of 1. Compare the approved and current sources when admitting a new fix, while preserving idempotent replay of an already submitted job.
3. Starting at 29 of 30 calls, two simultaneous fake gateway requests returned 200 and the count reached 31. Check the call limit in the atomic SQL increment. The per-run money check is separate. This trial didn't exceed a money cap.
4. The normal fix UI omits its budget. With three simulated 503 failures on Fast, the approval returned a 294,912 microdollar budget but the ledger charged the reader 610,668. Supplying the same budget explicitly limited it to a single 203,556 charge. A null job budget disables the check in jobs.mjs. The API suite's unbudgeted 503 test expects three charges, which conflicts with the default in CONTRACT_STAGES section 6. Enforce the promised default and preserve coverage of accounting for retries with an explicit larger budget.

See crosschecks.log. Run crosschecks.mjs from a disposable copy of the builder root with dependencies installed. It records observations. The unbound request is intentionally sent independently of the UI so it also measures legacy API behavior. The approval-call source check is a heuristic. Verify browser behavior separately.

## Mutation audit

The supplied K1 table contains 72 distinct rows, 32 kills before and 66 after. The additional 27 claimed kills come from the earlier J report. The supplied artifacts don't contain the exact 99 mutation operators, commands and fixtures. I couldn't reproduce the published 93/99 independently. I reconstructed the six documented survivors in separate temporary trees with one source change per run. The six unmutated controls passed. Five mutations failed for the intended reason. These are new targeted results, so adding them to the published score would mix two experiments.

| Mutation | New result | Distinguishing behavior |
|---|---|---|
| K03 | Killed | A duplicate at a nearly exhausted person cap returned person instead of duplicate. Held money stayed correct. The two implementations differ in reason. |
| K19 | Killed | A fake response echoed the identical grounded plan with whitespace. An extra proposal appeared. |
| K24 | Killed | At exactly 20 completed discussions a 21st job was accepted. The correct path saves the comment without a job. |
| K25 | Killed | A seeded running discussion should cause queue-only acceptance. The mutant launched a second job. This test covers an already visible job, not two simultaneous admissions. |
| K53 | Killed | Stored text retained a synthetic labeled password even though the view hid it. |
| K58 | Survived | Relaxing only the initial regex left the URL protocol check in place. HTTP remained rejected. Equivalent for the tested change. |

Run python3 replay.py /path/to/explainers/issue-7-builder with dependencies installed. See replay.log for baseline and intentionally failing mutant cases.

## Provider, privacy and containment scope

Fast uses Vertex first. An alternate Bedrock build needs reapproval. The adapter with missing AWS credentials refused with sent=false before a network call. The final infrastructure inventory doesn't establish usable Bedrock fallback. Best uses the worker gateway, with Vertex independent of Bedrock. Fake checks don't establish real provider access or quota. The provider door redacts system, user, discussion, search and specified structured fields. This is pattern matching. Images, opaque data and arbitrary unlabeled values aren't generally covered. The Best gateway excludes assistant content from its final pass.

The container arguments specify a non-root user, no network, read-only root and spec, dropped capabilities, no new privileges, memory and process limits, writable output and gateway directory, and temporary filesystems. Static checks can't establish actual runtime containment. Check the Docker receipts. The gateway uses a per-process monetary lock. Cross-process single ownership remains an operational assumption. Turnstile's verifier only compares hostname or action when both expected and returned values are available. Production domain restriction still needs the Cloudflare configuration check.
