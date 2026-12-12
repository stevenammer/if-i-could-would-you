# Final Moonshot release

[Current deployment, regression results and limits](moonshot/README.md) supersede the earlier checkpoints below.

# Upload repair · December 12, 2026

**Production reopened at 11:56 a.m. Eastern on [421f1b1](https://github.com/stevenammer/if-i-could-would-you/commit/421f1b105b456c40740b0c14bfa8b4813dbcb026).** This supersedes the earlier upload and function digest caveats. It doesn't certify a subsequent interface change or the owner's phone test.

## Cause

At 10:54:44 Eastern, the production API logged worker_not_found with worker_error for 23,025 TXT bytes. No filename or content was logged. The correct worker path was among the 15 candidates. The earlier local build ZIP successfully extracted text. I treated that as incomplete evidence because its digest differed from Netlify. The distinction mattered.

The build resolved file patterns from the builder directory. CLI 26.1.0 found no functions cache and repackaged from the repository root. I replayed that packaging step using the CLI's normalization and zip-it-and-ship-it 14.7.1 with Node 22.23.5. The resulting eight hashes matched the eight previous production digests. All eight lacked the worker. The old API package reproduced the logged error with a local multipart request.

## Change and proof of deployment

Only the builder netlify.toml changed. It pins the build to 22.23.5 and includes the extraction files and parser dependencies under both directory bases. The deployed runtime reports nodejs22.x. The pin applies to the build. Application JS, UI, database, Oracle and gifts are unchanged from [1c6cbbf](https://github.com/stevenammer/if-i-could-would-you/commit/1c6cbbf7a9e7529e71b76c034d091e747c39bf18).

Both sites were still manual production deployments. I pushed the configuration to fix/issue7-netlify-worker, paused generation, confirmed zero jobs and reservations, and deployed the builder. I compared all eight builder SHA-256 digests to the independently built archives, checked the schedule and static responses, verified the worker, migrations, role and spending controls, and reopened generation. Both unchanged gift functions were separately reconstructed and matched their production SHA-256 digests. Their jobs don't require the document extractor.

The patched API archive has SHA-256 98ebc5a197e5fe8fc7d50336c31d8352b4c1b8a3c59cc5a72ccea04bced97d64. I checked the three extraction files against Git and the four parser dependencies in every rebuilt ZIP. This comparison uses provider-reported digests. It doesn't require downloading live executable code.

## Tests and limits

- 139 targeted tests passed with no skips. The old package returned HTTP 400 for the import. The repaired package returned 201 for text/plain, omitted type and application/octet-stream. Each had one attachment at See, a completed simulated assessment and an import excerpt in context. The extractor retained the full normalized text. Markdown and PDF also extracted.
- The local probes unpacked fresh copies and appended an export for the existing extractor or route factory. They used an isolated test database and fake provider. The recorded digests are from the untouched ZIPs. A real phone, live challenge, AI interpretation and end-to-end gift generation remain separate checks.
- The live public smoke passed twelve page visits at 390 and 1280 pixels, including the two interactive samples. Chromium still logged the unsupported webrtc CSP directive. No added provider calls, spending changes, schema changes or role grants were needed.
- Full regression on 421f1b1 with Docker and the previously described generated PDF fixture passed all 933 tests in one invocation, with no skips, failures or cancellations. This includes the ledger traces and the previously intermittent upstream fixture.

## Future releases

Keep both sets of included_files patterns. From the repo root and from the builder directory, verify the actual CLI packaging path before promoting a deploy. Check the worker, extraction core, parser dependencies and normalized text with the full-size fixture. Compare the function hashes with the published deployment. Never use the presence of files in the first build directory as proof of what shipped. Preserve the live UI changes separately from this config patch.

## Earlier deployment and verification ledger

The following receipt describes the earlier deployment. The upload correction and rerun above supersede its packaging caveats.

# Issue 7 release evidence · December 12, 2026

**Live with generation enabled. Publication remains on hold.** This report covers [1c6cbbf](https://github.com/stevenammer/if-i-could-would-you/commit/1c6cbbf7a9e7529e71b76c034d091e747c39bf18) on fix/reader-thread. The later interaction reference, upload changes and personal phone test aren't certified here. Repeat checks for the next release. The [builder](https://if-i-could-issue-7.netlify.app/), [recap](https://if-i-could-issue-7.netlify.app/learn/) and [sample](https://if-i-could-issue-7.netlify.app/play/sample/) are separate reader destinations.

The final test invocation passed 932 of 933 with zero skipped. One mock connection reset. All four tests in that file passed unchanged on rerun. Browser smoke passed seven cases across two invocations. PostgreSQL passed all 16 checks. Lean checked 48 model theorems. Five of the six reconstructed mutations were detected. The original 93 of 99 result wasn't independently reproducible. Details and limitations follow.

## Deployment and live checks

1. Both production Netlify sites reported no linked repository or production branch. Verified clean snapshots, pushed the release to fix/reader-thread, paused generation and confirmed zero active jobs and holds. Deployed the builder, checked migration effects through 0012 including five indexes and twelve attribution columns, applied role SQL transactionally and verified ten effective privileges using the worker login.
2. The first Oracle archive was empty due to the working directory. Dependency installation stopped before replacement. Generation stayed paused. Preserved the original backup and verified the corrected archive contained 281 tracked files. After replacement, both services, three audit rules and eight worker hashes checked out.
3. Deployed gifts from the same release. Checked the builder's eight functions and schedule, two gift functions, public assets and configuration. Resumed generation at 07:02 Eastern. At 11:38 Eastern both sites were still ready, the worker and role checks passed, and no jobs or reservations were outstanding. No increase in the production spending ledger during these checks. Rollback rehearsals were local. No production rollback was performed.
4. The live browser opened landing, disclosures, builds, study and both sample hosts at 390 and 1280 pixels. Both samples responded to interaction. Chromium logged an unsupported webrtc CSP directive. The second run tolerated only that message. No containment assurance is attributed to that directive. The local API bundle extracted TXT, Markdown and PDF using a test export of its bundled extractor. An earlier test imported unbundled vendor files and failed. The production upload with the final reader attachment remains unverified.
5. Local ZIP SHA-256 values differed from the provider's reported digest field on all ten functions. The CLI packages again in a temporary directory. Local ZIPs aren't demonstrably the uploaded bytes. Static checks, function inventory and working routes provide evidence of deployment, with remote function byte identity unresolved.

## Bounded smoke tests

The isolated synthetic Fast build using Vertex returned a preview with HTTP 200. Best used the local OpenHands worker and Vertex. It stopped at the aggregate smoke reservation limit after 14 agent calls without a preview. Gross reservations across the exercise reached $1.936067 against $2.06 authorized. The padded usage estimate settled at $0.112461 with zero held. It isn't an invoice. No more paid retries. Neither run tested an actual visitor completing the live challenge and consent sequence. The live sample is a prebuilt card.

## What was released

GitHub main was fe2f19b7a76543a3d08911b0ede7537db7f12d10. The final Drive handoff identifies e3bd8d1. GitHub had no such commit object. I used Muse’s documented patch route. The 1,035,227-byte patch applied to that base. Regenerating the binary Git diff gave identical bytes, SHA-256 3a1ae8f29cd2592fa841c2551c3e7de8dd3dae7c34d07e8195238f11a3af0d0c. The restored commit is 54cd6fc and its tree is a5f52a83004cfd69d8e4abb66f6dfd48ceaf618d. This verifies the supplied change set, not the unavailable Git ancestry.

I limited changes to six observed release defects and their checks. The three repair commits are cbd5bed, 7ee219e and 1c6cbbf. The integrated tree is fd044aa14044f98f9b680da9997c796d48a0b729. The four spending ceilings remain $100 overall, $20 per Eastern day, $10 per network per Eastern day and $5 per browser. No feature or design pass.

| Observed on the recovered version | Change and release evidence |
|---|---|
| A tab could approve another tab’s unseen plan edit | Build and fix now send the displayed hash and revision. Stale hashes get 409. Browser request capture checks the actual payload at both widths. Older API clients that omit the fields can still approve the server’s current plan. |
| A second unused version 1 fix approval still worked after version 2 | Check the source at approval and admission, recheck before dispatch, and preserve idempotent replay. A second stale approval now gets 409. |
| Five simultaneous PostgreSQL comments started three replies | Hold a project transaction lock through the check and job insert. The release replay created one discussion and queued four comments. At 19 prior jobs the burst reached exactly 20. |
| Two calls from 29 of 30 advanced the engine to 31 | A conditional SQL increment admits one. The competing call gets 402. A stopped job still gets 403 and no reservation. |
| An omitted retry budget allowed 610,668 microdollars against a 294,912 quote | Enforce the approved ceiling and send a visible explicit fix budget. Simulated uncertain sends now stop after 203,556. Three attempts still work with an explicit 700,000 approval. |
| A late progress poll reloaded the same gift and erased the first tap | Reproduced in both Chromium skins by playing immediately and checking after 6.7 seconds. The frame now preserves the same origin, type and version while its signed URL has over a minute left. A different version or a missing URL still replaces or clears it. The smoke checks play state, version changes and revert. |

## Verification ledger

“Proven” below refers only to Lean statements. “Tested” means a check executed here. The mutation column counts only reconstructed changes run here. The original model and extension, executable tests, and complete axiom output accompany this ledger. The detailed independent reports describe the recovered version before repairs.

| Invariant | Proven | Tested | Mutation-tested here | Unverified or assumed |
|---|---|---|---|---|
| Reserved plus settled money stays within each scope. Refusal preserves balances. | Ledger.safety and reservation accounting for sequential abstract operations | 300 traces compared the JS model port with PGlite. PostgreSQL B1 and B3 raced competing claims with real migrations. | K03 distinguishes duplicate from exhausted person at the boundary. | Correct clocks, provider billing and every distributed interleaving. |
| A started reservation cannot disappear, settle twice or settle above the hold. | Clamping, retry idempotence, started rows and sweep folds | B2 raced settle, expiry, release and orphan recovery. Separate checks cover exact grace, plus 1 ms, midnight, reader and site. | No independent sweep mutation. | First-start timestamp and purge scheduling. The original started-release theorem reduces to settle and does not alone prove a fresh charge. |
| Stage, retry, run and hourly limits | Two serial orders with a fresh read, plus a stale-read counterexample | Stage cap 250,000 in PostgreSQL, explicit and omitted retry limits, competing gateway calls and stopped run. | No new run-limit mutation. | Lock participation, per-process gateway ownership and actual provider invoice. |
| Visitor, project, tier, operation, age, challenge, provider eligibility and consent | Owner, project and revision equality only | B4/B5 refusal paths, foreign and stale requests, invalid challenge, missing fallback credentials, browser approvals | No independent provider mutation. | Physical device challenge, dashboard hostname list, future provider availability and Bedrock fallback. |
| Edits invalidate proposals or approvals and fixes bind to the correct version | Single-ticket stale refusal, single use and authorize then edit | B6–B8, competing submissions, stale version and replay checks, two viewport request captures | K19 killed on a redundant proposal. | The proof assumes atomic transitions. SQL job creation and dispatch are separate. A checked revision is not a proof of complete prompt equality. |
| Context, privacy, assessment, storage and project isolation | None | B9/B10, packet, confirmation, redaction, queue and download checks | K53 killed by inspecting stored synthetic text. | Unlabeled secrets, images, opaque data, model interpretation and complete contextual fidelity. |
| Worker access, isolation, kill and pause | None | Docker, separate worker process under restricted SQL login, local migration interruptions, effective production grant checks | None in this replay. | Docker configuration tests cannot certify host isolation. Role access to allowed tables includes rows across projects. |
| Discussion, jobs, versions, sharing and resumption | Selected composition only | B12, C1/C2, browser journey, queue, preview, sharing, resume and debrief | K24 and K25 killed. K58 survived because the second protocol check continued to reject HTTP. | General liveness, every failure ordering and real recipient-device behavior. |

Lean 4.36.0 checked 32 original and 16 additional theorems. Only propext, Classical.choice and Quot.sound were used. No sorry, admit, custom axiom, unsafe proof shortcut or native_decide was found. Positive sweep and authorization witnesses check reachability. The trace oracle is a handwritten JavaScript port. It does not execute Lean against a production database.

### Counting and caveats

- The original suite discovered 930 tests. I observed 916 passes, zero failures and 14 skips, including 13 Docker-dependent checks and a missing external PDF. Muse reported 916 passes, one Docker environment failure and 13 skips. For the release run I enabled Docker and rendered the archived living-spec Markdown as a PDF to exercise the optional upload test. That fixture is distinct from the current phone import.
- The archived mutation table lists 66 kills out of 72 and refers to 27 earlier kills. The exact operators and harness for all 99 were unavailable. I ran six reconstructed single changes with passing controls. Five failed at their intended assertions. K58 continued to reject HTTP. Do not add those five to Muse’s 93/99.
- PostgreSQL 16 replay used a disposable loopback database with the real migrations, a pool of 16 and a replacement for the PGlite test adapter. Providers were synthetic. The original C1 test drained pre-reservation and could report a false failure. It now waits for an actual in-flight call and consumes only unreserved room.
- The independent source scanner looks for hash fields inline. Its false/false result misses the reviewedPlan helper. The request checks in e2e/stages.mjs measure what the browser actually sends. The legacy omitted-field observation is real and distinct.
- The four original stages worked at 390×844 and 1280×900. At 390×420 and 1280×480 the simulated keyboard checks measured placement and hit targets. They do not exercise OS keyboard behavior. Eleven final mobile screenshots were available for comparison. The fake provider can return a canned unrelated draft even while the journey passes. A scripted download retained the supplied concepts. Reader review of the plan remains important.
- Planning and discussion can consume the allowance. Send it starts generation immediately. There is no separate first-build approval after Spend. Sharing remains optional.

### Interpreting the run logs

- muse-full.log is the restored patch. pg-initial.log records the original race and the C1 synchronization problem. The independent reports in formal, security, ux and infra predate the release fixes.
- integrated-full.log, smoke.log, stages.log, adaptive.log, visual.log, chameleon.log and learn.log cover cbd5bed. A 402 versus 403 diagnostic mismatch was corrected in 7ee219e. The first stages run checked a reply while the thread was still refreshing. The same assertions subsequently passed unchanged. The adaptive, visual, chameleon and Learn flows exercised the earlier integrated UI. See the release-specific four-stage and browser smoke receipts for the final version.
- final-suite.log and clean-suite.log cover 7ee219e. The first run had one 502 from the loopback OpenAI-compatible mock, also seen on a file rerun. Diagnostics and the clean run passed. The first delayed experiments were inconclusive. The later socket trace identified the loopback reset. The first clean run’s printing helper exited after the completed TAP summary when its path was updated for the next checkout. Its test process recorded 933 passes. Neither the gateway test nor provider logic was relaxed.
- pg-release.log, proofs-release.log, images-release.log, replay-release.log and crosschecks-release.log use 7ee219e. These server, worker, proof and engine inputs are byte-identical in the final commit. The only subsequent files changed were public/app.mjs and e2e/smoke.mjs. The browser reruns of 7ee219e caught preview replacement, plus one transient Firefox radio-selection failure. preview-check.log reproduces the actual loss of the first tap in both Chromium skins.
- ship-suite.log, smoke-ship.log and stages-ship.log are the final integrated checks. preview-logic.log covers the same-version, version-change, origin-change, mode-change, near-expiry, expired, empty and removed cases for both formats. A browser navigation retry line is an intermediate attempt. Use each case’s final result.
- The keys and personal details used by the test fixtures are synthetic. The deployment receipt omits provider identifiers and local secrets. Private editorial materials and full screenshots stay in the owner’s Drive folder.

### Two reruns on the release commit

In the full run one request to an explicitly injected loopback mock returned 502. The socket trace in gateway-observation.log shows the client reusing connection 3 after 9.915 seconds, then ECONNRESET. Extending the local mock’s keep-alive lifetime yielded four passes. Running the entire gateway-upstream.test.mjs file again without any preload or code edits also yielded four passes. Production uses the Vertex path, not this test server. This is evidence of a timing-sensitive test, not a general retry guarantee. The release does not retry uncertain provider calls to hide it.

The first browser smoke run passed six cases. Firefox Best missed the age radio during the opening sequence. The same case passed using the existing Firefox Best selector with unchanged assertions. That makes seven successful cases across two invocations. The disclosure scrolls smoothly, so a click during movement may need a second tap. The new Chromium first-tap checks passed in both layouts on the first run. Fix and revert also changed the frame version as expected.
