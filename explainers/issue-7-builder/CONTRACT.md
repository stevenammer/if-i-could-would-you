# Issue 7 builder: interface contract (v2, Dec 7)

The seams that acceptance tests and the build share. The plan (WEEK_PLAN v14, sections 00 and 6) says *what*; this says *where*. Change a seam only by a new contract version noted in STATE.md.

## Layout
- `explainers/issue-7-builder/` is the builder site (Netlify site 1). `explainers/issue-7-gifts/` is the gift site (Netlify site 2).
- Node 22, ESM (`.mjs`). Shared code lives in `explainers/issue-7-builder/lib/` and the gift site imports it at build time (esbuild bundles it).

## Pure modules (unit-testable, no network, no DB)
| Module | Export | Shape |
|---|---|---|
| `lib/validator.mjs` | `validateGift(html, { behaviorIds })` | returns `{ ok: boolean, html: string, violations: [{ rule: string, detail: string }] }`. `html` has `"use strict";` auto-prepended to each inline script. `behaviorIds` is an array like `['b1','b2']`; each must appear as `data-check` exactly once. |
| `lib/inject.mjs` | `prepareRawDocument(html)` | returns the stored raw document: meta CSP, error reporter and `<meta name="generator" ...>` inserted into `<head>` with parse5. Run only on validated HTML. |
| `lib/privacy.mjs` | `screenText(text)` | returns `{ ok, findings: [{ kind, start, end }] }` (card, SSN, key-like strings). |
| `lib/caps.mjs` | `CAPS`, `LIMITS`, `reserveMicros({ call, tier, inputBytes })` | the 6.6 tables as data; reservation = 2x output limit at padded prices. |
| `lib/errors.mjs` | `classifyProviderError({ status, message, provider })` | returns one of `busy`, `retry`, `next_rung`, `rest`, `ops_access`, `blocked`. |
| `lib/eastern.mjs` | `easternDay(date)` | `YYYY-MM-DD` in America/New_York. |

## Database
- `lib/db.mjs` copies Interview Coach `src/db.js`: `productionSql()` (Netlify DB pool) and `pgliteSql(database)` for local tests.
- Migrations in `explainers/issue-7-builder/netlify/database/migrations/*.sql`, applied in order. Tests may load them into PGlite.
- `lib/ledger.mjs` exports `createLedger(sql, { caps, now })` with `reserve({ key, visitorId, netHash, micros, payer })`, `markStarted(key)`, `settle(key, actualMicros)`, `release(key)`, `expireStale()`, `totals()`. `payer` is `reader` or `site`. `reserve` returns `{ ok: true, id }` or `{ ok: false, reason: 'total'|'day'|'network'|'person'|'duplicate' }`.

## HTTP (local)
- `node explainers/issue-7-builder/dev-server.mjs --port <p>` serves both sites on one process for tests: builder at `http://127.0.0.1:<p>`, gift site at `http://127.0.0.1:<p+1>` (a different origin). Env:
  - `PROVIDER=fake` uses the fake provider. `FAKE_SCRIPT=<path to JSON>` scripts its next responses: an array of `{ "kind": "ok"|"sleep"|"status"|"block_prompt"|"block_output"|"max_tokens"|"recitation", "ms"?, "status"?, "message"?, "html"?, "json"?, "usage"? }`, consumed in order, default `ok`. The fake provider appends one line per call to `FAKE_CALL_LOG=<path>`.
  - `DATABASE=pglite` (in-memory) or `DATABASE_URL`.
  - `TURNSTILE_SECRET` accepts Cloudflare's published test secrets (`1x0000000000000000000000000000000AA` always passes, `2x0000000000000000000000000000000AA` always fails).
  - `WORKER_SECRET`, `ADMIN_TOKEN`, `BUILDER_KILL`, `NOW` (ISO time override for rest-mode and midnight tests), `GIFT_ORIGIN`, `BUILDER_ORIGIN`.
- Routes are exactly WEEK_PLAN 6.10 plus: `DELETE /api/projects/:id`, `POST /api/shares/:shareId/disable` (body `{ manageCode }`), `GET /api/projects/:id/status`, `POST /.netlify/functions/build-background` (worker: body `{ jobId }` plus header `x-worker-secret`).
- `POST /api/session` body `{ turnstileToken, adult: true|false }`. Sets cookie `i7v`.
- Gift site: `GET /raw/:id` (preview capability is query `?cap=`), `GET /g/:shareId` (wrapper).

## UI hooks (Playwright)
- Every step has `data-step="start|see|spec|approve|send|try|give"` on its container. Skin toggle: `button[data-skin-toggle]`; `<html data-skin="forum|terminal">`.
- Gift preview iframe: `iframe[data-gift]`. Primary actions are native `<button>`s with visible text from COPY_DRAFT_ISSUE7.md.

---

## v2 additions (Dec 7)

These pin the request and response shapes that v1 left open. All JSON. Ids are strings. Money is integer **micros** (USD x 1,000,000). Times are ISO 8601 UTC.

### Errors
- Any refusal is a 4xx with body `{ "error": "<code>", "message": "<plain words>" }`.
- Not found, and anything owned by another visitor: **404**. Missing or failed session, Turnstile or age check: **400, 401 or 403** (never 404 for a Turnstile failure). Worker or admin secret missing or wrong: **401 or 403**. A conflicting job: **409**. Rate limit: **429**.

### Session
- `POST /api/session` `{ turnstileToken, adult }` returns 2xx and sets `i7v` (HttpOnly, SameSite=Lax, about 1 year) for both `adult: true` and `adult: false`. A failed Turnstile check sets no cookie.
- Posting `adult: false` with an existing `i7v` marks **that same visitor** under 18. It stays under 18 for that cookie, even if a later post says `adult: true`. When an under-18 mark arrives while a job is running, the job stops and the project is deleted.

### Projects
- `POST /api/projects` `{ skin: "forum"|"terminal" }` returns `{ id }`.
- `PUT /api/projects/:id/see` `{ answers: [string, string, string], who?, moment?, idea? }`.
- `POST /api/projects/:id/spec-turn` `{ message }` returns `{ jobId }` (a background job, same machinery as builds). A duplicate of an in-flight turn returns the same `jobId`. After 6 coach turns, further turns are refused with 4xx, or status offers `review` / `simplify` / `stop`.
- `PUT /api/projects/:id/spec` `{ spec: { title, for_whom, moment, behaviors: [{ id, when, then }], look, words_to_include: [], out_of_scope: [] } }`. A spec with missing fields or no behaviors can be saved, but it can't be approved.
- `POST /api/projects/:id/approve` `{ tier: "fast"|"best", operation: "build"|"fix" }` returns `{ approvalId, specHash }`. An incomplete spec gets 4xx. Any later spec edit voids the approval: build and fix return 4xx until you approve again.
- `POST /api/projects/:id/build` `{ tier, turnstileToken, approvalId, specHash }` returns `{ jobId }`. If `turnstileToken` is missing or fails, you get 4xx and no provider call. A second build while one is active returns the same `jobId` or 409. A rebuild after a page refresh reuses the job.
- `POST /api/projects/:id/fix` `{ tapped, expected, got, tier, turnstileToken, approvalId }` returns `{ jobId }` and makes version n+1.
- `GET /api/projects/:id/status` returns at most 4 KB with `Cache-Control: private, no-store`:
  `{ status, jobId?, version?, rawUrl?, errorCode?, message? }`
  - `status` while working: `queued` | `running`. Terminal values: `done` | `failed` | `blocked` | `safety_rule` | `check_pending` | `resting`.
  - `rawUrl` is the preview of the **current** version: `<GIFT_ORIGIN>/raw/<id>?cap=<capability>`. It's present only when a valid version exists.
  - `message` carries the plain words, which must contain: "blocked" for a blocked prompt or output; "safety rule" when the build broke a safety rule twice; "check pending" when moderation is down; "used up" when free fixes are used up; "busy" on a 429 burst.
- `GET /api/projects/:id/versions/:n` returns `{ n, rawUrl }`. `POST /api/projects/:id/revert/:n` makes n the current version, and every version is kept.
- `GET /api/projects/:id/download` returns 200 with `Content-Disposition: attachment`. It's 4xx until moderation has passed.
- `POST /api/projects/:id/share` `{}` returns `{ shareId, url: "<GIFT_ORIGIN>/g/<shareId>", manageCode, expiresAt }`.
  - `shareId` is 128-bit random and URL-safe (at least 22 chars). `manageCode` is 6 to 16 chars and never appears in any URL. `expiresAt` is created + 30 days.
  - It's idempotent per version (same `shareId`). It's 4xx while moderation is pending or flagged.
- `POST /api/projects/:id/keep` `{}` opts the project into the archive and returns `{ recoveryCode }` (at least 16 chars, high entropy).
- `DELETE /api/projects/:id` returns 2xx and turns off the project's share links and previews. The ledger keeps the dollars.
- `POST /api/shares/:shareId/disable` `{ manageCode }` needs no session. A wrong code gets 4xx.
- `POST /api/report/:shareId` `{ category, note? }` needs no session. A report never takes anything down automatically.

### Gift site
- `GET /raw/:id?cap=...` serves a preview. `GET /raw/:id` with no cap is the published form; the wrapper's iframe uses it.
- Disabled, expired, taken-down, deleted, unshared-without-cap, wrong cap or unknown: **410**.
- `GET /g/:shareId` shows the wrapper. Before the click-through it has no iframe. After **Open gift**, it renders `<iframe sandbox="allow-scripts" src="/raw/<id>">` on the gift origin. The wrapper is **410** when the share is disabled, expired, taken down or its project is deleted.

### Worker
- `POST /.netlify/functions/build-background` takes `{ jobId }` plus the header `x-worker-secret`, and ignores every other body field.
- A repeat call for a job whose provider request has started makes no new provider call.

### Admin (`Authorization: Bearer <ADMIN_TOKEN>`)
- `GET /api/admin/spend` returns `{ totalReservedMicros, totalSettledMicros, days: [{ day: "YYYY-MM-DD", reservedMicros, settledMicros }] }`.
  - `day` is the reservation's own Eastern day.
  - Pending reservations count in `reservedMicros`. Settled ones count only in `settledMicros`.
- `GET /api/admin/export?since=<ISO>` returns `{ versions: [{ versionId, projectId, checksum }] }`. Only opt-in (`keep`) projects appear.
- `POST /api/admin/ack-export` `{ versionIds: [] }` acks per version.
- `POST /api/admin/takedown/:shareId` `{}` sets `taken_down` on the shared **version**.

### Client IP (dev server)
- The dev server reads the client IP from `x-nf-client-connection-ip`, falling back to `x-forwarded-for`.

### Fake provider
- Every provider call consumes exactly one `FAKE_SCRIPT` entry, in call order. That includes spec turns, builds, fixes and **moderation**. Once the script runs out, the default is `ok`.
- Entry fields:
  - `html`: the document returned to build and fix calls.
  - `json`: returned to spec turns and moderation calls.
  - `usage`: Gemini names (`promptTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`), used for settlement.
  - `sleep`: waits `ms`, then answers like `ok` with the same fields.
  - `status`: returns HTTP `status` with `message`.
- A moderation call reads `json.verdict`: `allowed`, `hosting_restricted` or `prohibited`. If `verdict` is absent, it reads `json.safe` (true means `allowed`, false means `hosting_restricted`). A default `ok` means `allowed`.
- **Order within one build or fix job:**
  1. The build call.
  2. Each retry after that, as needed: a free validator regeneration, the single `max_tokens` or `recitation` retry, a 429/503 retry, or a 403 next-rung call. Each one is a new call that consumes the next entry.
  3. Once the HTML is valid, one moderation call. Moderation retries on 503 each consume the next entry.
  - A blocked prompt or output consumes one entry and stops.
- `FAKE_CALL_LOG`: one JSON line per call, `{ "call": "spec_turn"|"build"|"fix"|"moderation", "kind": "<entry kind>", "provider": "<rung>", "at": "<ISO>" }`.

### Library seams
- `reserveMicros({ call: "spec_turn"|"build"|"fix"|"moderation", tier: "fast"|"best", inputBytes })`.
- `createLedger(sql, { caps, now })`: `now` is a function that returns a Date.
- `pgliteSql(pg)` takes a PGlite instance whose migrations the caller has already applied, and doesn't apply them again. Migrations must be safe to apply once to an empty database.

### Test hooks (only when env `TEST_HOOKS=1`; otherwise both routes 404)
- `POST /__test/clock` `{ "now": "<ISO>" }` sets the server clock for every later request and job. That covers the purge job, share expiry, the rest-mode date, Eastern-day rollover, reservation expiry and settlement dates. It overrides `NOW`.
- `POST /__test/run-scheduled` `{ "job": "purge" }` runs the scheduled purge once, synchronously, and returns 2xx when it's done.

### UI
- Opening `/` in the same browser resumes the reader's project at its current `data-step`, or shows a Continue or Resume button that does.
