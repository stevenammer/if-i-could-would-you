# Final reader pass: Opus triage (Dec 7 evening)

Sources: the combined PDF (Grok, Muse, DeepSeek, Gemini, Qwen, Venice), Muse's FINAL_REVIEW_MUSE_2026-12-07.md, and ChatGPT's "Worked for 1m" file (both on Drive). Every finding was checked against the v13 text. This file becomes v14 once Steven answers the open questions. Sonnet has not started yet (no STATE.md), so v14 lands before any code is written.

## Verified tonight
- **Netlify background functions:** `config.background` is the documented way to declare one, and the `-background` filename suffix still works. Retries fire only after an **error** (at +1 min, then +2 min), not while a call is still running. So Venice's "retry race" is wrong, and Venice's 50 s timeout cut is rejected.
- **Netlify DB:** a deploy preview gets a database branch **copied from production** (Netlify docs). DeepSeek is right.
- **Interview Coach** `src/db.js`, proven in production, uses one lazy module-level `getDatabase().pool`, with transactions as `pool.connect()` + BEGIN/COMMIT/ROLLBACK + `release()`. DeepSeek is right; Qwen's "pool per request" applies to a different driver.
- **v13 contradicts itself in these places:**
  - section 00's "processed in the US" vs the global endpoint
  - "AI may learn from it" vs the free tier being off
  - 6.11's "caught timeout releases its reservation" and "one smoke test"
  - 6.6's `SELECT ... FOR UPDATE` and 6.20's `sql.transaction([...])`
  - 6.9's flat 16,384
  - 6.18's DELETE (which disables shares) vs line 1221 (shares survive deletion)
  - 6.11's "purge only after ack" vs the opt-in archive
  - 7.7 still lists the iPhone and the 3-person stranger test
  - 00's "403 means rest" vs the Vertex-to-Bedrock ladder
  - the moderation table names Flash-Lite (Google only), so on the Bedrock rung moderation is dead

## ADOPT: engineering (no reader-facing words; goes straight into v14)
1. Name every background function with the `-background` suffix, as well as `config.background`. The vault's "fake provider sleeps 130 s" test runs on a real deploy preview to prove functions survive past 60 s.
2. Timeouts: Spec turn 90 s, builds and fixes 180 s. Log time-to-first-byte on each of Monday's 3 Vertex builds, run **at least 1 minute apart**. If p95 is over 45 s, latency becomes a bake-off gate.
3. Moderation moves **inside the build background job**, right after validation. It follows the provider ladder: Flash-Lite on Vertex, a small Claude yes/no on Bedrock. If the check is down, the version is "check pending" with a retry button and the export stays available. A failed check is never approval.
4. **403 falls through to the next rung,** and rest only happens when every rung is out. Bedrock `AccessDeniedException` is an ops fix (model access), not a reason to rest.
5. Ledger: copy Interview Coach `db.js` verbatim. Each reserve is one BEGIN/COMMIT with conditional UPDATEs in a **fixed order** (total, day, network, person); zero rows means rollback. Delete the `SELECT ... FOR UPDATE` and `sql.transaction([...])` lines. The ledger tables are the only record of spend: drop the `spent_micros` columns on `visitors` and `networks`. Run the concurrency test on the real DB, warm and cold, with 10 simultaneous reserves.
6. **A reservation with `provider_request_started_at` set never releases;** it settles at the reserve, even if the worker died. Spec turns get their own idempotency key and started-at marker. Turn off the SDKs' hidden retries. Settlement uses the reservation's own Eastern date.
7. **Lock down the background worker:** it accepts only a job id plus a server secret, and reads the provider, model, spec, owner, max tokens and reserve from the job row. Direct external calls get refused (vault test).
8. **The server enforces the age gate:** every AI-capable route and the worker refuse a missing or under-18 session (vault test). An under-18 answer is remembered in the session cookie and routes to practice plus the export.
9. **Raw gift access:**
   - `/raw/<id>` checks version state on every request: preview (short-lived owner capability), published (unexpired share, not taken down, execution not paused) or refused (410).
   - `taken_down` lives on the version, not just the share.
   - `frame-ancestors` is limited to the builder and gift origins, set from an env var for previews.
   - Headers: `noindex`, plus `Cache-Control: private, no-store` on raw and project responses.
10. **Validator additions** (each with a fixture):
    - ban `.source` and `.view`
    - ban computed `['constructor']`, `__proto__` and `prototype`
    - ban `Object.getPrototypeOf`, `Reflect.*` and `setPrototypeOf`
    - ban `<input type=password>`
    - reject unknown script types and `<svg><script>`
    - each behavior id appears as a `data-check` exactly once
    - auto-prepend `"use strict"` before validating (no wasted recovery)
    - the parent never posts into the gift
11. Approval record binds: spec hash, source version, model tier, operation, max deduction, provider. If a fallback changes the price or the provider, ask again.
12. **Stale-job guard:** before it commits a result, a job checks that the project still exists, isn't deleted, and is still on that revision. One active mutating job per project.
13. **Model text on the builder site is always text** (`textContent`): coach replies, titles, diffs, errors, the spec. Add a hostile fixture per field.
14. Turnstile: a separate build widget (`interaction-only`, `execute`), minted when the reader taps Approve. The server checks hostname and action.
15. Pin parse5 to the latest major and require a clean `npm audit`. DeepSeek's CVE numbers are UNVERIFIED; the pin costs nothing.
16. **After the first production deploy, the builder gets no deploy previews against real data:** fake provider plus synthetic data only (preview branches copy production).
17. **Recovery code and manage code** go in request bodies, never in URLs. Share creation is idempotent per version.
18. On a schema RECITATION, retry once with "don't quote exact text". When `blockReason` fires, name the likely cause and offer "simplify my words".
19. Status responses are tiny, and polling backs off from 2 s to 5 s. Show a dropped connection separately from a failed build.
20. Fix the stale lines:
    - 6.11 timeout and smoke test
    - 6.9's 16,384
    - 6.11's ack rule, which applies only to opt-in projects
    - 7.7's iPhone and stranger-test lines
    - "$5 is about 100 builds" becomes about 30 to 40
21. Update BUILDER_PROMPT_DRAFT for rounds 7 to 9: `"use strict"`, no `.view`/`.source`/`defaultView`, no alert, 100dvh, native buttons and labels.
22. Interruption tests on the fake provider:
    - refresh
    - double-tap
    - two tabs
    - delete mid-build
    - under-18 mid-build
    - midnight rollover
    - moderation down
    - Turnstile fail keeps the answers
    - a different browser
23. Playwright also runs in **WebKit**. Real iPhone behavior stays UNVERIFIED.
24. The bake-off reports cost per **successful** gift as well as cost per call. The 10 held-out specs count as burned after Tuesday, and the receipts say so.
25. **Cap the Spec at 6 coach turns,** then offer: review the draft, simplify, or stop.

## ADOPT: reader experience (Sonnet builds it; Steven approves every word)
1. **Start screen order:**
   - a warm line
   - a playable sample gift (the existing one, not a new one)
   - two doors: "Practice (no AI at all)" and "Build a real one"
   - a public "Build it yourself" guide link that needs no session
   - then the disclosures, one tap below
2. **Detect in-app browsers** (LinkedIn, Facebook, Instagram) and show a one-line nudge to open in the real browser, with a copy-link button. Use the same line in the Turnstile-failure message. Steven's test starts from inside the LinkedIn app.
3. After 10 s on any waiting screen, add words: "This can take a minute. You can leave and come back in this same browser."
4. A project URL opened without its cookie shows "This looks like a different browser. Open the link where you started" instead of a 404.
5. The budget meter carries the word "free" and "you won't be charged". It shows the expected cost with "up to", not the reserve.
6. On phones, Download moves under "More options (desktop)".
7. The chore-chart tile says "resets when you reload".
8. Add a Try checklist box: "Could someone use this without seeing the screen or using a mouse?"
9. Wording: "Use a nickname or make up details" becomes a normal option, not a warning.
10. A quiet "Start over (free)" link on every step after See.
11. "No internet" becomes "can't connect to other websites". "Under 15 minutes" becomes "about 15 minutes, longer when the AI is slow".
12. Default to Fast. Explain Fast and Best as a trade-off, not good vs bad.
13. The terminal `y/n` prompt gets `aria-describedby`. The live region speaks stage changes, plus a "still working" at most every 30 s.

## REJECT (this week)
- Venice's 50 s timeout (the retry race isn't real; see Verified).
- Qwen's per-request pool (Interview Coach's pattern is proven in production).
- Netlify AI Gateway as a third rung: it bills Netlify credits, which can trigger real money, and it's a new paid path.
- Async Workloads (a new seam two days out).
- A full HTML element allowlist (it would reject legitimate gifts; the targeted bans above cover it).
- "Ask a grown-up to sit with you" on the under-18 screen: Google's terms bar minors' use, even with an adult present.
- A separate screen-reader-friendly starter (the builder prompt already requires accessible output).
- Bedrock Guardrails (moderation on Bedrock replaces them).
- A GitHub Pages mirror of the practice page this week (it means publishing outside; revisit after launch).
- Measuring the "not for me" reader by whether they build. Practice counts as success.

## NO CHANGE (reviewers confirmed)
Architecture, the caps, the provider ladder, the sandbox model, the launch gate, delay-if-red, two skins, the Fast/Best toggle, retention, adults only, no DMCA registration, the explicit BLOCK_MEDIUM safety setting, Blobs, the Servo CVE (not relevant), and the Dec 31 price switch (the site rests Dec 29 anyway).
