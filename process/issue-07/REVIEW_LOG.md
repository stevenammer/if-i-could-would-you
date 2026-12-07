# WEEK_PLAN review log

Outside-LLM adversarial reviews of WEEK_PLAN.md, what was adopted and Steven's decisions. These get folded into the plan once all review rounds are in.

## Round 1: Grok (Dec 7)

**Adopted**
- R1.1 Background-function retries could double-charge. Build jobs carry one idempotency key. A retry re-checks the reservation before any model call and settles once. A vault test simulates a retry. (6.6, 6.10, 6.11)
- R1.2 Postgres reserve uses `SELECT ... FOR UPDATE` on the person, network, day and total rows (SQLite serialized this implicitly). (6.6)
- R1.3 Budget meter in plain cents ("about 12 cents of your $5"). (6.3)
- R1.4 A visible "rules this build follows" line on the Spec screen. (6.3)

**Rejected**
- Device fingerprinting: contradicts the Issue 6 privacy message.
- Grok's research list: no URLs or dates. Follow-up sent asking for sources.
- The Claude prefill concern: the product never calls Claude.

**Found while checking Grok (Opus)**
- A sandboxed `allow-scripts` iframe can navigate itself (Firefox sandbox tests; no shipping CSP navigate-to). A share-link gift can beacon the recipient's IP.
- IPv6 /64 rotation inside one /48 can grief the $20/day cap.
- An infinite-loop gift can freeze the tab, possibly the builder page on Android. Note it in the security review.

**Steven's decisions (Dec 7)**
- Griefing: Turnstile on **every build** (not just session start) plus a per-/48 network cap. No accounts.
- Share links: keep them. The recipient sees an "Open gift (made by a stranger with AI)" click-through before it runs. The validator rejects any http(s) text and any location/navigation code. Residual risk accepted and documented.
- Content: Gemini built-in safety filters on every call, **plus** one cheap AI review (Flash-Lite, about $0.001, site caps only) before any share link is created. Blocked output shows "this build was blocked."
- Practice: an optional "Practice first (free)" button on the start screen.

**New assumptions:** A10 (default Gemini safety settings), A11 (idempotent retries), A12 (row locks), A13 (validator blocks navigation and http text; string-building is residual), A14 (no fingerprinting; the site states its limits honestly).

**Open with Grok:** sources for its research list; mitigations for the self-navigation beacon and the /48 griefing.

## Round 2: Gemini Deep Research (Dec 7)

Plan v3 folds this in; section 11 has the full adopted list.

**Critical catches**
- Safety filters default to Off on new models (confirmed in Google's docs).
- An HTML-attribute breakout through server-side srcdoc templating.
- on* handlers bypassed the script-only checker.
- No ownership checks on project routes.
- A full-spec schema on every turn killed the interview.
- The validator's `//` rule would reject normal comments.

**High**
- 429 vs 403 handling.
- Reservation leaks on caught timeouts.
- A lifetime network cap locks out carriers. This also corrected Grok's /48 idea.
- Free recoveries were uncapped.
- The free-tier fallback trains on reader input.
- The 7-day purge broke 30-day share links.
- Mobile download and share UX.

**Partly adopted:** the Google budget (alert, not automatic billing shutoff).

**Steven's decisions:**
- Shared gifts stay 30 days.
- The free-tier fallback is OK with honest "AI may train on what you type" messaging.
- Fixes are billed to the reader's $5.
- The workflow doc was pushed to see-spec-send (docs/ADVERSARIAL_PLANNING_LOOP.md, commit 3d882cd).

**Optional follow-up for Gemini:** exact trial-exhaustion error JSON, LOW-thinking token use for short JSON, implicit-cache threshold.

## Round 3: ChatGPT (planning account out of credits, likely "Luna" tier) (Dec 7)

The strongest round so far: about 50 findings, many grounded in Steven's own repo and past issues. Nearly all of it was adopted into plan v4 (new section 6.15, plus 6.11, 7.2, 7.3, 7.7, 8, 9 and 11).

**Highlights**
- The Gemini terms' under-18 bar (verified in the Gemini API terms).
- The free tier is paid-only for the EEA, UK and CH.
- A "Build it yourself" export, so readers can repeat the process without the site.
- An honest terminal that never fakes tool calls.
- Behavioral tests independent of the model's selectors.
- Test manifest recorded before implementation.
- Critical path reordered to prove the risky path Monday.
- Caught a v3 contradiction: the loop called Haiku on no-change ticks.

**Steven's decisions**
- Adults only.
- Bedrock fallback for everyone, then the free tier for the US only.
- The gate overrides the date (delay Issue 7 if it's not green).
- No paid DMCA registration.

**Process change (Steven):** every round is a full pass plus a tailored addendum and the open questions. The prompt template is now Parts A, B and C.

**Next:** Perplexity, full pass plus a sourced-verification addendum.

## Round 4: Perplexity (Dec 7)

It read both files and the repo front page, but skipped most of its Part B verification (it said so itself). A follow-up was sent.

**Critical, confirmed by Opus:** a sandboxed srcdoc frame inherits the wrapper's CSP (Firefox 149's own test checks this), so every shared gift would render blank. Fix: no srcdoc; gifts load by URL from the sandbox site with their own header CSP.

**Also adopted**
- Gemini API terms say "not for consumer use" and human reviewers may read inputs, so the free tier is off by default.
- The pre-share AI check can be prompt-injected; it's labeled a weak extra layer.
- Scope-aware global checks in the validator; the validator runs before the reporter is injected.
- One combined start screen.
- "Surprise me" kept; the diff view is cut first.
- Limited-run notice.
- Honest wording on the per-person cap.
- Unverified provider facts are now launch blockers.
- Public-repo hygiene.
- Names scrubbed from the shareable plan (private companion LOCAL_PATHS_PRIVATE.md).

**Steven's decisions**
- Free tier off.
- Archive opt-in.
- Delay Issue 7 if not green (kept).
- His wife knows the account risk.

**Same session:** the Issue 6 LinkedIn edits were made in Chrome (cover uploaded, stray comic link removed, Jingle link updated). Waiting on Steven's Republish click.

## Round 4 follow-ups: ChatGPT and Perplexity (Dec 7)

**ChatGPT**
- Verified the Vertex section 20(d) minors clause, and that 20(f) allows immediate suspension.
- Free Trial terms (Dec 4, 2026) have no blanket ban on public apps, but no explicit permission either.
- Drafted all user-facing copy (COPY_DRAFT_ISSUE7.md) and the stranger-test protocol (STRANGER_TEST.md).
- Suggested this message to Google Billing Support (the account holder would send it):

> I'm running a small, noncommercial educational experiment that teaches adults how to build simple applications with generative AI. The website will be publicly accessible, but live AI generation will be restricted to adults aged 18 and older. Visitors won't receive API credentials, pay for access, or directly access the Google Cloud project. The application will make limited server-side Gemini requests through a Google Cloud free-trial billing account created before November 16, 2026, which hasn't been upgraded. Could you please confirm: 1. Whether this existing trial's credits remain eligible to cover Gemini platform API usage. 2. Whether the trial may support this limited, public-facing educational application. 3. Whether an adult-directed application with an age confirmation screen satisfies Section 20(d) of the Service Specific Terms, or whether additional age-assurance measures are required. The experiment will stop before the trial expires or its available credits are exhausted. We don't intend to upgrade the billing account.

**Perplexity**
- Corrected G2 (Explore inherits the parent's model; the env var also needs _FORCE=1).
- G10: the 60 s figure is for streaming; the plain sync limit is unverified, so all model calls now run as background plus poll.
- G12: rate-limit numbers corrected.
- G13: Turnstile replay is eventually consistent.
- Bedrock: no training on inputs (FAQ, secondary quote); Guardrails about $0.15 per 1k text units.
- Netlify geo is context.geo.country.code, not a header.
- The DMCA fee is confirmed at $6 per 3 years; Steven's decision stands.

**Next:** Mistral Le Chat ("Vibe"), with the full pass plus an EU/GDPR/open-weights addendum.

## Round 5: Vibe / Mistral Le Chat (Dec 7)

Plan v7 folds this in (new 6.16 plus edits).
- Caught a leftover srcdoc in the share-wrapper text.
- Verified the caching floor (4,096 tokens; caching dropped) and the Netlify 60 s sync limit.
- Clarified the Issue 7 rehearsal vs coach.
- Added heartbeat teardown, sendBeacon/Worker bans, invisible per-build Turnstile, two-channel alerts, the AI Act generator marker and GDPR one-line scoping.
- Not adopted: the Mistral fallback and moderation, DMCA registration.

**Steven:** no Google message, self-testing on laptop plus Android, Vertex key in use, no more follow-ups.

**Same session (Issue 6 live fixes):**
- Duplicate "Security" subtitle removed.
- WSJ (paywalled) replaced with Newser's free summary.
- Poll link added.
- Wrap Up list labeled as an AI report, plus a Dec 7 update.
- Web edition deploy 6b170d20; GitHub 32b5415.
- LinkedIn edits made in the editor, waiting on Steven's Republish.
- Comic post published on LinkedIn.

## Round 6: Qwen (Dec 7; Steven ran Qwen with the Kimi prompt)

Strong code-level round. Plan v9 adds section 6.18.
- **Validator holes:** WebRTC, global escapes (top-level `this`, `Function`, `.constructor`) and SMIL.
- **Mobile:** load-event navigation detection replaces the heartbeat kill.
- **Moderation and money:** moderation before download; 96 KB fix reservations; version-based idempotency; a defined recovery state machine; a bigger Best-model budget.
- **Teaching:** the export now carries the full output rules plus phone save steps; first-name privacy nudge.
- **Fact restored:** G12 (code rate-limit rules are 2 Free / 5 Pro; round 4's correction was about dashboard rulesets). Opus re-verified.
- **Bake-off:** held-out split and a fixability round.
- **Saved:** builder prompt draft (BUILDER_PROMPT_DRAFT.md).
- **Schedule:** no builder code exists yet, so the Wednesday launch is unlikely, and the delay rule applies.

**Asked Steven:** whether to stop the Claude-Session commit trailer on public repos, and whether to rewrite old history.

## Round 7 prep (Dec 7)
Kimi wasn't answering, so the next round goes to Muse. Muse can act and has weak boundaries, so the prompt now opens with ground rules: read-only, no logins, posts or contact, no hitting the live sites beyond one page load, testing only in its own sandbox, nothing paid. Its Part B asks it to actually test the browser claims (srcdoc CSP inheritance, WebRTC under connect-src, self-navigation load events, alert no-ops) locally.

## Round 7: Muse (Dec 7)

**Adopted (plan v10)**
- `defaultView`/`ownerDocument` ban plus required `"use strict"`.
- The timeout release-vs-settle contradiction fixed (after-send settles).
- One per-call limits table.
- An expiry-vs-in-flight vault case.
- links.py never passes 401/403.
- Section 5 marked done.
- Reuse map 6.19, including the Issue 4 Vision Quest production code.

**Corrected**
- The Vision Quest uses the global endpoint.
- The Guardian link works.
- Gmail is already resolved.

**Steven**
- Wednesday launch with full scope, Fast/Best included ("just stitching it together").
- Muse handles the prep jobs (MUSE_TASKS.md).
- Four more reviewers to come.
- SONNET_START.md is written but on HOLD.

## Round 8: DeepSeek (Dec 7)

Strong infrastructure round; plan v11 adds 6.20.
- Prove both providers with real calls Monday night.
- No double model call on background retry (`provider_request_started_at`).
- Neon pooled driver or a single-transaction reserve, tested on the real DB.
- Builder CSP `frame-src`.
- MAX_TOKENS settles at actual usage.
- Honest US-processing line.
- `window`/`self` and `@import` bans.
- Minimum bake-off first.
- Adult framing.
- Shared versions survive deletion.

**Rejected or corrected**
- "No public SSS repo": wrong; it's public.
- DMCA: Steven declined.

**Muse handoff:** Steven gets MUSE_TASKS.md (updated with window/self and @import fixtures) now; it doesn't depend on later rounds.

## Round 9: Venice (Dec 7)

Venice reviewed the repos without opening the plan files.

**Adopted:**
- The ledger is based on Interview Coach's live Netlify DB `reserve`/`settle` (`@netlify/database` pool).
- SSS's regex validators are not vendored (they're static-only).
- Apache-2.0 NOTICE for SSS files.
- All model calls in the background (schema latency).
- Two-tier spec schema.
- 2x output reservation.
- IC `model_jobs` recovery shape.
- Error classes.
- Receipts folder process/issue-07.

**Muse bundle received and validated:** 40 specs (30/10), 53 hostile and 20 benign fixtures, and the save guide. Filed in `~/organize/week-2026-12-07/muse/`.

**Rounds left:** about 2 (Steven).

## Round 10: the readers' pass, all eight models (Dec 7)

Every model walked the flow as seven readers. Opus triage: FINAL_PASS_TRIAGE.md. Plan v14 adds 6.22 and rewrites section 00.

**What everyone agreed on**
- The start screen was a wall of disclosures, so it now leads with a sample gift, Practice and the guide.
- "AI may learn from it" and "processed in the US" were both wrong.
- The recipient warning called a loved one "a stranger".
- The meter read like a bill.
- There was no screen-reader pass.

**New catches**
- **Muse:** the LinkedIn in-app browser doesn't share cookies with the phone's browser.
- **ChatGPT:** the worker can be called directly; a dead worker could release spent money; preview vs published raw access; stored XSS through model text on the builder; deleting during a build; Turnstile hostname and action checks; no-store caching.
- **Qwen:** `.source`/`.view` and computed-constructor escapes; raw expiry and takedown; delete vs shares.
- **Venice:** moderation dead on the Bedrock rung; 403 should fall through; one source of truth for spend; RECITATION retry.
- **DeepSeek:** the ledger transaction form; preview DB branches copy production; Turnstile execute mode.
- **Gemini:** download on phones; the starter shortcut; teen refresh; a password-input ban.
- **Grok:** a calm "start over"; a plain non-AI door.

**Rejected:** Venice's 50 s timeout (Netlify retries only after an error), Qwen's per-request pool (Interview Coach's module pool is proven), the AI Gateway rung, Async Workloads, a full HTML allowlist, "ask a grown-up".

**Steven's answers:**
1. Privacy sentence: yes.
2. Recipient wording: yes. All copy in his voice.
3. Starter shortcut: yes.
4. Deleting a project turns off its links.
5. Manage code: yes.
6. TalkBack: yes.
7. Green track waits until after the gate.
8. Netlify: auto-recharge stays; very conservative deploys, test locally.
9. Abuse contact: his email.
10. Eval spend: $50 hard stop.
