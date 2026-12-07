# Who said what: ten review rounds of the Issue 7 builder plan

I planned the Issue 7 "Make Somebody a Present" builder with Claude Opus as the planner, then handed the plan to every free chat AI I could get to answer. Nine rounds attacked the engineering. Round 10 made each of them walk the flow as seven different readers. Opus checked every claim against the plan and the docs before anything changed.

This page is the scoreboard: what each model added, what it got wrong, and what it changed in the plan. The full plan is `WEEK_PLAN_v14.md`, and the round-by-round log is `REVIEW_LOG.md`.

## How it worked
- **Opus** wrote the plan, ran the grounding checks, triaged every review, and kept one "final truth" section at the top so the build session never has to untangle the history.
- **Every round was a full pass,** not just "what's left," plus a short addendum aimed at that model's strengths and the current open questions.
- **I made the calls.** The models argued; when it touched money, safety, readers or my wife's account, I decided.
- **Round 10 was different:** each model read the final plan as seven readers:
  1. someone who opposes AI
  2. someone scared of messing up, on an iPhone in a drive-thru line
  3. a five-minute skeptic
  4. someone worried about security after Issue 6
  5. the person who gets the gift
  6. a London reader using a screen reader
  7. a curious teenager

## The models

### Grok (round 1, round 10)
- **Added:** the first big money catch. A background job that retries could charge twice, so every build got one idempotency key and a single settle. It also gave us the plain-cents budget meter and the "rules this build follows" line.
- **Readers' pass:** a calm "I'm stuck, start over (free)" on every step, a plain door for people who don't want AI at all, and making the share warning the loudest thing on the share screen.
- **Got wrong or thin:** its research list came with no sources. Its device-fingerprinting idea was rejected because it contradicts Issue 6.

### Gemini, Deep Research (round 2, round 10)
- **Added:** six critical catches:
  - Google's safety filters default to **off** on new models.
  - An HTML attribute breakout.
  - `on*` handlers slipping past a script-only check.
  - Missing ownership checks.
  - A full-spec schema on every turn that killed the interview.
  - A validator rule that would have rejected normal comments.

  It also found reservation leaks on timeouts, and that 7-day purges broke 30-day share links.
- **Readers' pass:**
  - Hide Download behind "More options" on phones, since iPhones open .html files badly.
  - Let a starter idea skip straight to a draft plan.
  - Never call the sender "a stranger."
  - The teen who taps "No" just refreshes.
  - Ban password fields inside gifts.

### ChatGPT (round 3, round 4 follow-up, round 10)
- **Added:** the strongest single round, about 50 findings:
  - Google's under-18 terms.
  - The free tier being paid-only in Europe.
  - The "Build it yourself" export, so readers can repeat this without my site.
  - An honest terminal view that never fakes tool calls.
  - Behavior tests the AI can't game.
  - Proving the risky parts first.

  It drafted all the user-facing copy and the stranger-test script.
- **Readers' pass:** the security catches nobody else had:
  - The background worker can be called directly from outside.
  - A worker that dies mid-call could release money already spent.
  - Gift links need separate "private preview" and "published" permissions.
  - AI text shown on the builder page could carry an attack, not just the gift.
  - Deleting a project mid-build.
  - "Processed in the US" was wrong for Google's global endpoint.
- **Its last line:** stop planning, the next useful information comes from running the software. That's where we are.

### Perplexity (round 4, round 4 follow-up)
- **Added:** the catch that would have broken every shared gift. A sandboxed frame loaded with `srcdoc` inherits the page's security policy, so gifts would have rendered blank. Gifts now load by URL from a separate site. It also flagged that Google's free tier says "not for consumer use" (so the free tier is off), and corrected several platform facts.
- **Got wrong:** it skipped most of its own verification list, and said so.

### Mistral Le Chat, "Vibe" (round 5)
- **Added:** caught a leftover `srcdoc` in the share wrapper. It verified the caching floor and the 60-second limit, and added the EU AI Act generator tag and a one-line GDPR scope.
- **Not adopted:** a Mistral fallback (a new paid vendor).

### Qwen (round 6, round 10)
- **Added:** validator holes (WebRTC, global escapes, SVG animation), detecting navigation on phones, moderation before download, a recovery state machine, and a held-out test split.
- **Readers' pass:**
  - Event objects (`.source`, `.view`) still hand a gift a window reference.
  - Copied raw gift links outlived expiry and takedown.
  - Deleting a project left an ex's link working for 30 days.
- **Got wrong:** it said to open a new database pool per request. Interview Coach's shared pool is proven in production, so we copy that.

### Muse (round 7, prep work, round 10)
- **Added:** closed the `defaultView` escape and made `"use strict"` required. Fixed a timeout money contradiction, and built one limits table. Then it did the prep jobs: 40 test specs, 73 attack and harmless gift files, and a save-and-open guide for every phone.
- **Readers' pass:** the finding that mattered most for real readers. **Almost everyone opens the link inside the LinkedIn app,** whose browser doesn't share cookies with Safari or Chrome, so a half-built gift can just vanish. The fix is a one-line "open in your browser" nudge. It also caught the false "AI may learn from it" line and four stale lines that would have taught the tests the wrong money rule.
- **Got wrong (round 7):** a couple of facts that Opus checked and corrected.

### DeepSeek (round 8, round 10)
- **Added:** prove both AI providers with real calls before building, never call the AI twice on a retry, test the money locks on the real database, and frame everything for adults.
- **Readers' pass:**
  - Google's structured output got slow, so timeouts went up.
  - The database transaction has to run on one connection.
  - Test copies of the site get a copy of the live database, so real readers' gift text would leak into previews.
- **Got wrong:** it claimed See / Spec / Send has no public repo. It does.

### Venice (round 9, round 10)
- **Added:** pointed the money ledger at Interview Coach's live code, moved every AI call to the background, and adopted the two-tier spec schema.
- **Readers' pass:**
  - If Google is down, so is the safety check, so Bedrock gifts could never be shared.
  - A Google 403 should fall to the backup, not shut the site.
  - Spend was tracked in two places.
  - A long list of cheap config fixes.
- **Got wrong:** it said Netlify retries a job while it's still running and wanted 50-second timeouts. Netlify only retries after an error, so that was rejected.

### Kimi
Didn't answer. Its slot went to Qwen.

### Claude Opus (planner)
- **Caught on its own:**
  - Gifts can still navigate themselves.
  - IPv6 address rotation could grief the daily cap.
  - Several contradictions inside its own plan.
- **Corrected by reviewers:**
  - See / Spec / Send's license is Apache-2.0, not MIT (Venice).
  - Explore subagents use the parent model (Perplexity).

## What it added up to
- About 150 engineering findings over nine rounds, roughly 30 of them critical or high.
- Round 10 added about 25 engineering fixes and 13 reader changes.
- The models agreed most on the reader side. In round 10, every model:
  - wanted the start screen to show a finished gift before any warnings
  - said the privacy line was wrong
  - said the recipient warning called a loved one "a stranger"
  - said the free budget meter read like a bill
  - said nobody had tested with a screen reader

What none of them can tell me is whether a real person finishes a gift and sends it. That comes from shipping, and only if the safety gate is green.
