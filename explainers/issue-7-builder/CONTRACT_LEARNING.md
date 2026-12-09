# CONTRACT L1: the learning loop (Read, Study, guided Create, Debrief)

Steven, Dec 8 (verbatim, via the ChatGPT handoffs in Drive): "Dude. I want this thing to be the culmination of see spec send and effort and all of my work." "Basically the study section, a see spec send view/ codex looking view for the terminal." And: "they should read my lesson which will be my intro and then me explaining how I used this link to build my daughter a fidget trading game...give them the game free. Then ask them to try it in tldr. Then they go straight to see page. With little highlights and arrows explaining how to do everything like wispr flow and then after their whole build, they get a debrief from a coach like an earlier coaching app and see spec send. And then they can see the whole site and navigate to the piece they need to study in the study section, or the actual newsletter itself to reread. Or go back to their same build or start a new build."

Reuse first. Every new file states its source (repo, commit, path) or "new" with the reason. Nothing here changes the ledger, caps, sandbox, approval, moderation, engines or hosting contracts.

## 1. Read and Study (static, free, no account, no model calls)
- **Source of truth:** the published issues in `stevenammer/if-i-could-would-you` (`issues/issue-0N.md`, their covers, comics and explainer links). The text, art and links are shown exactly as published. Issue 7 is added only when Steven's manuscript is final.
- **Reuse:** the my study app shell at `my study app` commit `acbe8a4`: `public/js/study.js`, `study-utils.js`, `fsrs.js`, `learning-loop.js`, `public/css/study.css`, `nc-study.css` and their tests. Port the shell and the learning mechanics only. No sales content, employer data, leader features, auth or server sync.
- **Curriculum:** one `public/learn/curriculum.json` built by a script from the issue sources: per issue `{ id, title, date, articleHtml, cover, comic, explainers[], lessons[], cards[], quiz[] }`. Each lesson has a stable `lessonId` and an anchor in the article. Each card and quiz item carries `source: { issue, quote }`, where `quote` is a verbatim sentence from that issue (the build script fails if a quote isn't found in the source).
- **Progress:** browser-local only (localStorage), FSRS scheduling as in my study app. Reload keeps it. Nothing is sent to the server.
- **Routes:** `/learn` (all issues), `/learn/<issue>` (read), `/learn/<issue>/study` (cards and quiz), deep links `/learn/<issue>#<lessonId>`. Existing explainers open in a new tab at their published Netlify URLs.

## 2. The guided path
- The newsletter CTA deep-links to `/?start=see`, which opens straight into See (the age, privacy and consent gates still come first, as today).
- **The free gift:** `/play/<slug>` shows a featured gift from a server-side allowlist (`FEATURED_GIFTS`), served from the gift origin like any shared gift, playable with no session, no age gate and no build. Until Steven's real game exists, the allowlist holds the existing sample gift.
- **Coach marks:** a small layer that attaches tips to real controls marked `data-coach="<step>"` (see-idea, see-context, spec-review, send-budget, try-check, give-share). A tip advances when the reader does the thing, not on a Next button. Skip, dismiss and replay; resumes after reload; never covers money, consent or error messages; keyboard and screen-reader reachable (focus moves to the tip, Escape closes it); respects reduced motion. Its progress is stored apart from the build, and a reader who finished or skipped it once doesn't see it again unless they press replay.

## 3. Debrief
- Offered when a build ends (ready, failed or stopped) and kept on the project: `GET /api/projects/:id/debrief`, `POST /api/projects/:id/debrief` (creates it once; idempotent).
- **Evidence packet:** built server-side from the project's own state only: goal, See answers (settled vs open), spec versions, approvals, budget and spend events, engine outcome, behavior checks, reader reports, fixes, final status. Each item has an `evidenceId`. No raw uploads, secrets or logs.
- **Output:** `{ summary, strengths: [{ observation, evidenceIds, lessonId }], improvements: [{ observation, evidenceIds, action, lessonId }], nextActions, outcome }`. The server rejects any item whose evidenceIds aren't in the packet or whose lessonId isn't in the curriculum, and never shows a score.
- **Model:** one Fast call through the normal ledger, paid by the site (counted in the daily and total caps, not the reader's $5), at most once per project. If the model is unavailable, blocked or over a cap, a deterministic debrief built from the packet is shown instead, labeled as such.
- The coach can't call tools, change the project or approve spending. Reader text inside the packet is data.

## 4. Navigation and my builds
- After the first journey (or any time from a "Skip to the site" link): Read, Study, Create, My builds.
- **My builds:** the person's own projects (the cookie identity), newest first, each with its stage, last version, spend and debrief. Resume opens the exact stage; New never touches older projects. Other people's projects are never listed or opened.

## 5. Collaboration
Not in this contract. Comments, adoption and forks from See it. Spec it. Send it. get a written portability assessment first (source paths, gaps, effort); Steven decides.

## 6. Proof
Hidden acceptance tests before code: every issue 1-6 readable with its art and links; every card and quiz quote is verbatim in its issue; FSRS progress survives reload; zero network calls to model providers on /learn; /play works with no session; coach marks advance on real actions, skip and replay work, keyboard and Escape; debrief rejects invented evidence and lesson IDs, falls back without a model, is created once, and never shows another person's project; My builds isolation; the existing builder gates stay green.

## 7. Pinned details (test hooks, Dec 8)
- Curriculum at `/learn/curriculum.json`; issue pages `/learn/<id>` and `/learn/<id>/study`; ids `issue-01`..`issue-06`. Covers and comics are served by this site (byte-identical copies), not hotlinked. Every published `if-i-could-issue-N.netlify.app` link is kept. The build command is `npm run learn:build`; it fails if any quote isn't verbatim.
- Study controls: a "Show answer" button, then "Again", "Good" and "Easy" buttons.
- `/play/<slug>`; the default featured slug is `sample`; /learn and the start page link to it.
- A coach tip is an element with `[data-coach-tip]` and `role="tooltip"` (or `role="dialog"` when it holds buttons), with a "Skip" button inside; a "Show the tips again" button in the nav replays them.
- The debrief JSON includes `source: "coach" | "fallback"` and `evidence: [{ evidenceId, kind, text }]` (the packet items it may cite). The debrief shows on the project page under `[data-debrief]`.
- `GET /api/builds` lists the caller's own projects (newest first: `{ id, title, stage, updatedAt, spentMicros, hasDebrief }`); the nav has Read, Study, Create, My builds, and a "Skip to the site" link on the start page.
