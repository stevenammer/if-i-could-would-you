# Issue 7 builder: build notes

Written by the builder (Claude Sonnet 5.5), Dec 7, 2026. Plan: WEEK_PLAN v14. Interface: CONTRACT.md v2.

## Assumptions (written before coding)

1. **Everything runs on the fake provider.** Real Vertex and Bedrock adapters exist behind the same interface but were never called. Keys come only from env (`VERTEX_API_KEY`, `AWS_*`).
2. **One request handler, two hosts.** `lib/app.mjs` is a Web-standard `Request -> Response` handler for the builder; `lib/gift-app.mjs` is the gift site's. Netlify functions and `dev-server.mjs` both call them, so the tests exercise the same code that would deploy.
3. **Raw ids are version ids.** `/raw/<versionId>?cap=<capability>` is a preview; `/raw/<versionId>` with no cap is the published form and needs an unexpired, enabled, not-taken-down share of that exact version.
4. **Preview capability** is an HMAC (server secret) over version id and expiry, valid 2 hours.
5. **Approvals are single use.** A build or fix consumes its approval. Posting the same `approvalId` again returns the same `jobId` (that's the "rebuild after refresh reuses the job" path). A new build needs a new approval.
6. **One active mutating job per project.** A build or fix while another job of a different approval is queued/running gets 409; a spec turn while a spec turn is in flight returns the in-flight `jobId`.
7. **Turnstile:** the two Cloudflare test secrets are answered locally without a network call (their documented behavior). An unset `TURNSTILE_SECRET` fails closed. A missing token always fails, even with the always-pass secret. Real secrets call Cloudflare siteverify.
8. **Who pays:** reader-caused calls (spec turns, builds, reader-requested fixes) are payer `reader` (all four caps). Automatic recoveries (validator regeneration, max_tokens/recitation retry, fresh start) and moderation are payer `site` (total and day caps only).
9. **Any error after the provider request was sent settles at the full reserve** (6.6, 6.22 item 6), HTTP errors included; it never releases to zero, because `provider_request_started_at` is set before the call. Only a request that provably never left (no credentials configured) settles at 0. (Changed Dec 7 on review; the first pass settled HTTP errors at 0.)
10. **Retries inside one job:** 429 (busy) and 503 each retry up to 2 times with short backoff; then the job ends `failed` with "busy" in the message. 403 falls to the next rung (vertex, then bedrock). Bedrock AccessDeniedException is `ops_access` (failed, not resting). Rest happens only when every rung is out or a site cap is hit.
11. **Fallback re-approval (6.22 item 11).** An approval records one provider and its max deduction. If a build or fix would fall to a rung with a different provider or a higher max deduction, the job stops before reserving anything for that rung: `status: failed`, `errorCode: reapprove`, `reapprove: { provider, maxMicros }` in status, and the message asks the reader to approve again. `POST approve` takes an optional `provider` (one of that call's rungs); the client sends the one status named, and that rung goes first. `failed` + `errorCode` keeps to the contract's fixed list of terminal statuses.
12. **Moderation verdicts:** `allowed` = download and share; `hosting_restricted` = download only; `prohibited` = version discarded, job `blocked`. Moderation down after retries = version kept, job `check_pending`, preview works, download and share refused until `POST /api/projects/:id/recheck` passes.
13. **The privacy screen refuses any finding server-side** (card, SSN, key, bank, phone, email, street address, date of birth) on See answers, spec text, spec-turn messages and fix text. The browser runs the same screen while typing.
14. **Rest mode** returns 4xx `{ error: "resting" }` (423) on build/fix/spec-turn, and status reports `resting` when no job is active.
15. **Starter shortcut is client-side** data (no model call): a tap fills a draft spec and `PUT`s it.
16. **The share manage code** is stored as a hash for checking and AES-GCM encrypted (server secret) so a repeat `POST share` for the same version can return the same `shareId` and code.
17. **The gift site needs the builder's database.** Netlify DB is per site, so the gift site's functions read the builder DB through `NETLIFY_DB_URL`/`DATABASE_URL` env. Needs a deploy-time decision (open question 1).
18. **The sample gift** is the "For Alex" movie-night card from the coach explainer (`explainers/issue-7-coach/index.html`), ported as a playable gift (repaired so the surprise stays visible), validated like any build, embedded in `lib/sample-gift.mjs` so the bundled gift function needs no file read, and served at `/raw/sample` with the raw-gift headers. (Coordinator decision, Dec 7; the first pass had an invented sample.)

## Open questions

1. Gift site DB access: **decided (Dec 7): env URL, as built.** The builder database's connection string lives only in the gift site's server env (`NETLIFY_DB_URL`), never in files or client code.
2. Mid-job price change on fallback: **decided (Dec 7): ask again** (see item 11 below).
3. Contract says `CAPS` keys are free-form. I used `{ total, day, network, person, freeRecoveries }` in micros and also accept `totalMicros`, `dayMicros`, `networkMicros`, `personMicros` in `createLedger`.
4. Privacy finding `kind` names: `card`, `ssn`, `key`, `bank`, `phone`, `email`, `address`, `dob`.

## Added during the build

5. **Contract vs plan.** Where they differed, the contract won:
   - Rest mode answers build, fix and spec-turn with **423** `{ error: "resting" }` (a 4xx as the contract asks), and status says `resting`.
   - Routes beyond 6.10 and the contract's additions, kept because the UI needs them: `GET /api/config`, `GET /api/session`, `GET`/`PATCH /api/projects/:id`, `POST .../confirm` (the reader's "it works", which resets the fresh-start counter), `POST .../recheck` (Check again after check pending), `POST /api/admin/switch`, `GET /api/admin/reports`.
   - Spec turns use the build machinery (jobs table, background worker), as the contract says, rather than a synchronous call.
6. **Fresh start** opens after two fixes in a row without "it works". It's free to the reader and counts as one of the 3 free recoveries (payer `site`). Tapping "It works" resets the count.
7. **IPv4 has no /48.** The hourly /48 build limit only applies to IPv6 clients; IPv4 is covered by the per-site hourly limit and the /32 network cap.
8. **Burst rate limits** live in Netlify's `config.rateLimit` on five route functions (session, spec-turn, build+fix, share, report+disable). The in-process limiter is opt-in locally (`RATE_LIMIT=1`) so tests from 127.0.0.1 don't trip it.
9. **Netlify layout.** Builder: `api` (`/api/*`), five rate-limited route functions sharing the same handler, `build-background` (the `-background` suffix **and** `config.background`), `purge-scheduled` (daily, 3:17 AM Eastern). `node build.mjs` copies `public/`, the browser privacy screen and practice mode (`/practice/`, from `explainers/issue-7-vibe-coding/`) into `dist/` and writes `dist/_headers` with the CSP; `frame-src` is `GIFT_ORIGIN`, and the build fails if `GIFT_ORIGIN` is unset. Gift site: `raw` (`/raw/*`) and `wrapper` (`/g/*`), bundling `../issue-7-builder/lib`. Never deployed.
10. **The fake provider** also restarts its script when the file is rewritten with identical contents (it checks the write time), so a test that writes the same script twice gets a fresh script both times.

## Browser smoke (e2e/smoke.mjs)

- Chromium and Firefox, each in the forum skin (with fix and go-back) and the terminal skin: all pass.
- **WebKit: unverified.** Playwright's WebKit won't launch on this machine (missing system library `libavif.so.16`). `E2E_WEBKIT=1` runs it where it works.
- **Firefox finding.** Playwright's Firefox sometimes never reports the `load` event for a page whose sandboxed, cross-origin sample iframe is loading, though the window's own `load` does fire (checked in-page). The smoke waits for `domcontentloaded` and retries a stalled navigation once, with a label. This looks like a Playwright Firefox issue, not an app bug, but a real-Firefox manual check before launch is cheap.

## Tests

`npm test`: 109 node tests (validator, units, ledger, provider adapters offline, privacy, and the API through `dev-server.mjs` on the fake provider, including the round 10 #22 interruption cases the fake can drive). `npm run e2e`: the browser smoke above.

## CONTRACT.md v2 checklist

Checked each bullet against the code and tests. Implemented: layout; all six pure modules; db.mjs, migrations, ledger seams; dev-server (ports, every env var, fake script and log, Turnstile test secrets, client-IP headers); every route and body shape; error codes (404 for others' projects, 401/403 for secrets, 409, 429); session cookie and sticky under-18 with mid-job stop and delete; spec-turn job, duplicate, 6-turn cap with review/simplify/stop; approve and void-on-edit; Turnstile on every build; status shape, 4 KB, no-store, required keywords; versions and revert; download disposition and moderation gate; share shape, idempotence, 30-day expiry, moderation gate; keep and recovery code; delete; disable; report; gift-site 410 cases and the wrapper's click-through; worker secret and repeat-after-start; admin spend, export, ack, takedown; fake provider order and verdicts; test hooks (and 404 without them); UI data-step, skin toggle, `iframe[data-gift]`, resume.

Not implemented or only partly:
- **WebKit** isn't verified (see above).
- **Real providers** were never called (by instruction); the adapters are only tested offline against stand-ins.

## Review fixes (Dec 7, second pass)

- Validator: `this` is allowed only in methods, getters/setters, class field initializers and static blocks (rule `this_outside_method`); top level and plain functions are rejected. The builder prompt says so.
- Any error after the request was sent settles at the full reserve (item 9 above).
- Project routes with no cookie, an unknown cookie or a malformed id answer 404 (was 401 for no cookie); a bad percent-escape in a path is 404, not 500.
- Spec turns: the job row (unique key per project and turn) is created before the turn counter moves, so two simultaneous posts make one job and one provider call. The client sends its turn number; a resend of a turn the server already has returns that turn's job.
- Re-approval on fallback, the For Alex sample and the gift-site DB decision are recorded in items 1, 2, 11 and 18.
- Ledger comments no longer contain the literal names of the banned patterns, so a text search finds none.

## Plan-rule fixes (Dec 7, third pass)

- **429 parses the message.** A 429 is `busy` by default. It's `rest` only when it names billing, credit, a spend cap or limit, a budget, payment or a free trial. Vertex's ordinary "Resource has been exhausted (e.g. check quota)" is busy, so one of those followed by a good answer finishes the build with nothing resting. Plain "quota exhausted" and `insufficient_quota` with no money words are now busy too.
- **Double-tapped spec turns make one call.** The guard stays in the database: the job's idempotency key is project + turn number under the live-unique index, so the second insert loses. Two additions: a turn number ahead of the server's count is refused as stale, and a post with no turn number that repeats the last turn's exact words within 10 seconds (checked against that turn's job row) is that turn again, which covers a second post read after the first turn already finished. The 6-turn cap is unchanged. Tests: `test/plan-fixes.test.mjs`.

## Reader-facing fixes (Dec 7, fourth pass)

- **Gift first.** The For Alex sample is the start screen's `iframe[data-gift]` (allow-scripts, loaded by URL from the gift origin, titled), above the two doors, which sit above the disclosures. The hook follows the gift on screen: the sample on Start, the preview on every other step, so there's only ever one.
- **Spec resume.** When the project has a coach reply, the coach box opens on the Spec step, so a reload or a later visit shows the latest reply and its questions. All coach text is still set with textContent.
- **Try.** Each spec behavior gets its own "Did this work?" checkbox (plus "Not yet", which opens the fix form). The single "Did it work?" heading is gone. The stopping-rule questions are unchanged.
- **Waiting.** Every wait (build, fix, coach turn, Check again) shows the approved line after exactly 10 seconds: "This part can take a minute. You can leave and come back to this page in this same browser. Your gift will still be here." The line "It's still working. You haven't done anything wrong." came off the plain wait. There's no separate generation-taking-time state: a timeout ends as `failed` with "The AI took too long to answer", so that line isn't used anywhere now.
- **Smoke.** It covers all four in both browsers and both skins: a coach reply carrying `<img src=x id=pwn>` survives a reload as text, and an 11-second coach turn and build show the 10-second line. Another Playwright Firefox finding: after a long wait, it loses track of the preview frame even though the gift is running (its heartbeat reaches the page, which the smoke checks in-page). The Firefox runs reload at Try, a real resume path, before driving the frame. `E2E_ONLY=firefox|chromium` runs one browser.

## Skins keep the spec (Dec 7, fifth pass)

- Try now shows "Your plan: <title>" and a folded "The plan you approved" list. Give shows the title line. Both are set with textContent. Spec (the title field) and Approve already showed it. The skin switch only changes `data-skin` and the terminal log: the preview iframe, its `/raw/` URL and its sandbox stay put. No page script calls `postMessage`; the page only listens to the gift's own messages.
- The smoke titles the plan `Probe for Sam <img src=x id=pwn3>` and flips skins at Spec, Approve, Try and Give in every run. It checks the title is visible as literal text, and at Try that the preview's src, sandbox and single `data-gift` frame are unchanged.

## Best: the agent engine (CONTRACT v3, Dec 8)

### Assumptions (written before coding)
1. **Run id = the agent_build job id.** The gateway finds the reader (visitor and network) through it and reserves every call
   as `job:<runId>:gw:<n>`, so the job's existing leftover settlement covers gateway calls too. A run with no job row (tests,
   probes) is site-paid.
2. **The gateway translates.** The Vertex key is an express-mode key, and Vertex's OpenAI-compatible endpoint needs a project
   and OAuth, so the gateway speaks OpenAI chat completions to the agent and Gemini `generateContent` upstream (tools as
   `parametersJsonSchema`, Gemini 3 thought signatures kept per run for replay). `GATEWAY_UPSTREAM_URL`/`KEY` switch it to a
   plain OpenAI-compatible pass-through. Thinking is set to LOW at the gateway, outside the agent.
3. **Money lives only in the ledger.** The run's spend is the sum of its gateway reservations; there's no spend column on
   `engine_runs` (the round 10 rule and its test). A per-run lock makes "check the cap, then reserve" atomic in one process.
4. **Cached prompt tokens** are metered at a padded cached rate (`PRICES.flash.cached`, a quarter of the padded input price).
5. **Bundle HTML** follows 11.1: `<script src>`, `<link rel=stylesheet>` and media `src` may name the bundle's own files; every
   other single-file rule stays. Path depth 4 means at most 4 path segments. `img-src` stays `data:` (11.1 changes only
   script-src and style-src), so bundle image files can't be shown by `<img src>`; the prompt steers art to CSS, inline SVG and emoji.
6. **Spec moderation** blocks only `prohibited`; `hosting_restricted` goes on (the output check runs again). A down check is
   `check_pending` with nothing built or charged.
7. **The kill switch** is a host tripwire (decoy file read, honey endpoint hit): every live run stops with `tripwire`, and new
   builds get 423 until `POST /api/admin/incidents/clear`. A gateway decoy hit kills only that run.
8. **Not built here:** an auditd/fanotify watch on the deploy host (the local hook is `POST /__test/file-access`); the
   `ENGINE=opencode` adapter (it reports `engine_unavailable`); seeding a Best fix with the previous bundle's files (the agent
   rebuilds from the spec plus the reader's report as data).

### The real run (Dec 8, `node scripts/engine-real.mjs`)
Spike star spec through the full app path on ENGINE=openhands, gemini-3.8-flash only, metered by the gateway:
spec moderation, approve Best (up to $1.00), build, 26 live events, one fix round (the checker caught an external URL),
done with 4 files, preview in the real builder page (tap: score 0 to 1; Reset restores), zip download (4 files, CRCs good).
- **Cost $0.1217** ($0.1187 agent through the gateway + $0.003 moderation), against the spike's $0.68. 21 calls,
  116,046 prompt tokens (34,061 served from Gemini's implicit cache at the cached rate), 4,695 output tokens.
- **Time 187 s** wall clock, approve to done.
- Caching is Gemini implicit caching on a stable prefix (a short fixed system prompt instead of OpenHands' long default,
  stable tool schemas, append-only history); thinking LOW at the gateway. Trimming is the bigger saver.
- Earlier attempts found two real bugs, both fixed: the editor wrote output 0600 as uid 10001 (the host couldn't read it),
  and my harness framed the preview outside the builder origin. Moderation forced onto flash needs LOW, not MINIMAL, thinking
  (script-only; production moderation stays on flash-lite).
- Total real spend for all attempts and the probe: $0.508 of the $3 cap (tally in spike-out/, gitignored).

## Stage budgets (CONTRACT v4, Dec 8)
- Ported, not rebuilt: `lib/quest.mjs` is SSS `vision-quest.js` verbatim (Apache-2.0, VENDORED.md); its spec tests 1, 2, 4, 5, 6 and the weights test run in `test/quest.test.mjs`. Search keeps `researchRecord`'s record shape and "nothing checked" default; spec export and paste-back follow `portableQuestPrompt` / `importPortableMemo`; every model draft carries the preflight label.
- Money: no new spend path. Search, See help and revise are jobs through `callOnce` (search with a flat `SEARCH_MICROS` and its own provider). `stageUsed` is one SQL sum over a project's job reservations by stage. `callOnce` checks the stage cap, then a Fast turn's own budget, before every reservation; the ledger's caps still decide last.
- Tests: `test/stages.test.mjs` covers section 8 items 1 to 7; item 8 is the ported spec-5 test over `lib/quest.mjs`, `lib/stages.mjs`, `lib/search.mjs`, `lib/messages.mjs`, `public/app.mjs` and `public/index.html`. Browser: `node e2e/stages.mjs` (Chromium: whole quest, search, AI pass, see.md, spec.md, prompt, feedback, revise, a refused budget, then a Fast and a Best turn).
- Calls made where the contract was open or didn't add up:
  - 8.2 says the next *search or* assist after one 30_720 assist under a 40_000 See cap is 402. With section 2's exact rule (used + reserve > cap) a 2_000 search still fits (at most 30_720 used). Built as section 2 says; the test shows the assist refused at 40_000 and a search refused once the remainder is under 2_000.
  - A turn approved without `budgetMicros` keeps the v2/v3 rules (no turn-budget check, so the free validator regeneration still runs; `GET /send` reports the approval's max as its budget). A budget, once given, is enforced at approve, build or fix, and inside the job.
  - Moderation is site-paid, so it counts in the Send stage's spend but not against the person's $5.
  - A "not connected" search makes a job that ends done with the record, charges nothing and doesn't count toward the three.
  - `spec_revise` status can be larger than 4 KB (a full proposed spec, up to about 14 KB after `normalizeSpec`), so it stays under the v3 16 KB agent-build allowance rather than the 4 KB one. Nothing enforces 16 KB beyond those field limits.
  - Status `result` labels use the preflight label; see.md's AI draft section uses `QUEST_MODEL_LABEL` as section 3 says.

## Bring your own context (CONTRACT v5, Dec 8)
- Routes in `lib/import-routes.mjs`, registered through the stage dispatcher, so every one is 401 without a session, 403 under 18, 404 for someone else's project, and `private, no-store`. Storage is migration 005 (`imports`, `import_pending` for an uploaded chat export waiting for a pick, `projects.assessment`, `projects.adaptive`). The original file is never stored, only its extracted text and name.
- Limits: 10 imports, 102_400 bytes of kept text, enforced in one transaction with the project row locked. What passes the total is cut on a UTF-8 boundary and says so (`trimmed`, `keptBytes`, "We kept the first N KB of this one. The rest didn't fit."). A paste over 102_400 bytes on its own is a 400; a file's extracted text is trimmed instead.
- Privacy: the vendored detector plus labeled passwords and account numbers, plus any email or phone-shaped number (the detector skips example domains and 555 numbers; an import is the reader's own text, so those are flagged too). Excerpts are the first 4 characters and `****`. Only imports with no flags or confirmed ones are ever put in a request; the export masks every flagged value in every file.
- Assessment: one `import_assess` job (See stage, payer reader, 110 KB in, 2048 tokens out, reserved at its max before `refuseOverStage`), at most 5 per project. Imports go in as `<imported id source kind>` blocks with the text escaped, so an import can't close its own wrapper. `validAssessment` keeps a `settled` item only if every quote is really in that import (whitespace and case folded); anything else becomes `inferred`. Two settled answers for one key become a conflict. Assumptions always start unapproved.
- The shortened quest: settled guide steps fill in, in the guide's order, up to the first one that isn't settled (the vendored quest needs steps answered in order). Playback is always the reader's. A settled conflict about a guide step answers it. Prefilled answers are listed with a Change button. A plan JSON brought in as kind `spec` (raw, fenced, or the CONTINUE reply shape) becomes the Spec when there isn't one yet.
- Images: one `import_vision` call (vertex only, See stage), run inside the upload request so the picture is never stored; the job keeps only the import id.
- Export (`GET /export?format=md|zip&include=imports`) is free: no job, no ledger row. see.md is written even mid-quest with what's still open.
- File parsing (hostile input). Libraries, all pure JS, no native code, no install scripts:
  - **fflate 0.8.4** (MIT, 101arrowz, actively maintained, zero deps) for zip, docx and odt. Used through the streaming `Unzip` so the entry count and the bytes actually inflated are counted as they come out; a lying size header doesn't help a bomb. Over 1,000 entries or 50 MB inflated is `zip_bomb`.
  - **unpdf 3.0.0** (MIT, unjs, a serverless build of Mozilla pdf.js with no dependencies) for PDF, with `isEvalSupported: false`, no font loading, no auto-fetch and no worker. pdf.js never runs PDF JavaScript.
  - **parse5** (MIT, already here) for HTML. Script, style, template and head content are dropped, nothing is fetched.
  - RTF, XML, chat exports (ChatGPT `mapping`, Claude `chat_messages`) are small readers of our own. XML drops any DOCTYPE and never expands declared entities; only the five built-in and numeric ones are decoded. docx reads only `word/document.xml` (macros and embedded objects are never opened).
  - Every parse runs in a `worker_threads` Worker with `resourceLimits` (256 MB old space, 32 MB young, 4 MB stack), an empty env, and a 15 s timeout that terminates it. A crash, timeout or out-of-memory is a plain 400.
- Netlify: production functions take request bodies up to about 6 MB, so the upload limit is 6 MB per file (CONTRACT_HOSTING section 4), 413 with a plain message above it. Locally the dev server takes up to 7 MB and marks anything bigger as too large. `netlify.toml` ships the worker and parsers as included files because esbuild can't follow `new Worker(url)`.
- 30-call limit: an agent build stopped by the call cap now says it ran out of steps (`MESSAGES.outOfSteps`), with the charge; the spending-limit words stay for money.
- Tests: `test/imports.test.mjs` (routes, codes, trim, cap, privacy gating, every parser, bombs, 413, chat pick, vision, assessment checks, shortened quest, see.md sections, export and redaction, round trip, prep, copy). Browser: `node e2e/adaptive.mjs` (Chromium and Firefox, forum and terminal).
- Open for Steven: the vision rung is Vertex only (no fallback); the assessment cap of 5 per project is mine; a late import re-assesses only when the reader taps "Check what changed".

## Hosting: Netlify app + Oracle engine worker (CONTRACT_HOSTING, E5, Dec 8)
- **ENGINE_REMOTE=1 on Netlify.** `runJob` refuses every `agent_build` job (a Best build or the Best fix it spawns) with `reason: 'remote'` before it reads, claims or charges anything, even when `build-background` is called with the right secret. Fast jobs are unchanged. Status, preview, share and download read the same tables as before; the app's engine only reads `engine_runs` there.
- **The worker** is `bin/engine-worker.mjs` (section 6: no arguments, runs until SIGTERM, `DATABASE_URL` with `I7_WORKER_DATABASE_URL` overriding it, `ENGINE=fake|openhands|opencode` with the app's fake env, its own `ENGINE_DATA_DIR`, results only through the DB): `createContext` with `engineWorker = true`, so the same `runJob`/`runAgentBuild`/`createEngine` path runs, with the gateway and honey endpoint on the worker host. One job at a time, oldest `seq` first, with the app's claim. Heartbeat every 15 s (`WORKER_HEARTBEAT_MS`) on the claimed `attempts` only. Before every claim: the incident kill switch, `BUILDER_KILL`, `pause_generation`, then everything `restReason` covers (date, caps). Between engine steps (every 2 s, beside the guard) only the kill switch stops the job (engine stopped, job fails `tripwire`); a pause turned on mid-job lets it finish and blocks the next claim (section 6). A run ended from the app side has its container halted.
- **Claim race fixed.** Resuming an agent build whose provider request had started used to claim with `status IN ('queued','running')` after a separate heartbeat check, so two workers could both take a stale job. The heartbeat test is now inside the UPDATE.
- **Worker death.** The job keeps a stale heartbeat; the next claim (after 60 s) resumes the same engine run with the same id, and the ledger already holds what the first attempt metered. On start the worker removes any `i7-run-*` containers left by a dead one.
- **Secrets fail closed.** Deployed (`NETLIFY=true`, `CONTEXT`, or the worker's `I7_DEPLOYED=1`), `createContext` throws unless `I7_SECRET` or `WORKER_SECRET` is set. The random fallback is for local runs and tests only. The gift site goes through the same check, so it needs one of them too. The worker must use the builder site's `I7_SECRET`.
- **The `i7_worker` role** is `ops/oracle/i7_worker_role.sql`, run by the owner on the Netlify DB. Granted: the contract's tables, plus `projects` and `visitors` read-only (section 6). The job code needs a few more, each narrow and marked EXTRA: SELECT approvals, SELECT switches, INSERT events (and its sequence), honey_files, and EXECUTE on `i7_set_current_version` (migration 006, SECURITY DEFINER, sets only `current_version` and `updated_at` of one project). The app uses that function too, so a finished build moves the current version the same way on both sides and the role never writes `projects`. No DELETE anywhere, so the guard leaves deleting an under-18 visitor's projects to the app (which already does it when they answer). `test/engine-worker.test.mjs` runs every worker query as that role (`SET LOCAL ROLE`), and `test/engine-worker-process.test.mjs` (DOCKER_TESTS) runs the real `node bin/engine-worker.mjs` logged in as `i7_worker` on a throwaway Postgres 16, with the role file applied as the owner would.
- **Images for arm64.** `lib/engine/openhands/Dockerfile` builds OpenHands SDK 1.44.0 on `python:3.13-slim-trixie` with `constraints.txt` (the spike image's `pip freeze`), for any architecture; the spike image was amd64-only. `test/openhands-image.test.mjs` runs a full build in it against a fake upstream ($0). OpenCode's image was already portable. On Oracle they're built natively and pinned by image id in `/etc/i7-worker/images.env`.
- **Host tripwires.** The worker plants three decoys at real paths (`~i7worker/.aws/credentials`, `~i7worker/.ssh/id_ed25519`, `engine/.env` beside the run folders) and registers their canaries; auditd watches them for reads (`-p r -k i7_decoy`). `ops/oracle/i7-tripwire-watch.mjs` (root, no network, no credentials) follows the audit log and sends each decoy path to the worker's Unix socket, which records an incident and sets the kill switch. The honey endpoint is on the worker's loopback.
- **Install (one command, once Oracle is clear):** `ops/oracle/install.sh` (defaults `ubuntu@100.84.48.80`, `~/.ssh/oci_ornith_a1`). It ships `git archive` of HEAD, stops if the box runs any other container or listening service (`FORCE=1` overrides), then `remote-setup.sh` as root: docker and auditd, Node 22.23.5 checked against nodejs.org's SHASUMS256, user `i7worker` (no login, docker group), the app under `/opt/i7-worker/app` (root-owned, `npm ci --omit=dev`), both images, decoys and audit rules, both systemd units. The worker stays stopped until `/etc/i7-worker/worker.env` (root 0600, from `worker.env.example`) has no `REPLACE_ME`. Note: the docker group is root-equivalent on that box; the box runs nothing else, which is the point of the contract.
- **Pre-deploy gate:** `npm run gate:predeploy` = `npm test`, the full suite with `DOCKER_TESTS=1`, the portable images built and run (`test:images`), and the Playwright smoke. Run it before any deploy of the app or the worker.
## The learning loop (CONTRACT L1, Dec 8)

- Sources: `npm run learn:build` rebuilds `public/learn/**` and `lib/learn/lessons.mjs` from `learn/issues/*.md` and `learn/generated/*.json`; it fails if a quote isn't verbatim (`learn/DROPPED.json` lists what it cut). `npm run learn:check` fails if the committed files are stale. To pull a newer newsletter: `node scripts/learn-sync.mjs --from <checkout>` (records the commit and sha256 in `learn/SOURCE.json`). To redraft cards: `python3 scripts/learn-generate.py [issue-0N ...]` (free Gemini, offline; the key never prints).
- Study is static and makes no network request: each study page carries the cards and quiz as JSON text in a `<template>`; FSRS progress, quiz misses and momentum live in localStorage (`i7_learn_*`). Flash cards open straight onto the first due card.
- `/play/<slug>` runs on the gift origin. The builder 302s there (dev route; `dist/_redirects` in production). The gift site serves it through `explainers/issue-7-gifts/netlify/functions/wrapper.mjs` (`config.path` includes `'/play/*'`; `/raw/play/*` is under `raw.mjs`'s `/raw/*`).
- Coach marks: `public/coach-marks.mjs` (engine) + `public/coach.mjs` (the six steps). Progress in `i7_coach`.
- Debrief: one per project (`debriefs`, migration 006), one Fast call on the `spec_turn` row, payer `site` through the ledger; any invalid output, a provider error, a block, a cap or resting gives the deterministic fallback, labeled. `lib/debrief-core.mjs` is pure.
- My builds: `GET /api/builds`, `/builds/`. `?start=see&new=1` always starts a new project.
- Tests: `test/learn.test.mjs`, `test/learning-loop.test.mjs`; browser `npm run e2e:learn` (Chromium).
- Open for Steven: every new string is in COPY_TODO under "Learning (L1)"; the card drafts in `public/learn/curriculum.json` deserve his read.
