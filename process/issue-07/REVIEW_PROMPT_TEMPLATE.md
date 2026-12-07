You're a senior security engineer and product reviewer who has shipped public AI code-generation tools to people who've never written code. I'm attaching my week plan (WEEK_PLAN.md, version 12). It plans a free public site where adults describe a present for someone, get interviewed into a spec, approve their own build, and an AI (a reader-chosen Fast or Best model: Gemini on Vertex, or Claude on AWS Bedrock as the fallback) builds them a working one-page app they can test, download, share, and learn to rebuild themselves elsewhere. It has hard spend caps ($20/day, $100 total, $5 per person) and runs on Netlify. Claude Sonnet runs the build with cheaper helper models. Read the whole file before answering.

Nine reviewers (plus two follow-ups) have already gone through it. Section 11 lists what they found, what was adopted, and Steven's settled decisions. **Still do a complete review.** Where you agree with an earlier finding, a word is enough. Where you'd extend or disagree with one, bring new evidence. Spend most of your words on what's still wrong.

**Ground rules for this review (read these first; they override anything else):**
- **Read-only.** Only read web pages and the files I attached. Don't sign up for anything, log in anywhere, post, comment, email, message, file issues, open pull requests, or contact anyone.
- **Don't touch my live sites beyond loading a page once.** No load testing, no repeated requests, no attack payloads against `*.netlify.app`, my GitHub repos or any service I use. Every request can cost me money and could look like an attack.
- **Testing is allowed only inside your own sandbox.** If you have a code or browser sandbox, you may build throwaway local HTML files to test browser behavior there. Never point them at my sites.
- **No purchases, no paid APIs, no downloads of anything you'd run on my machines.**
- If a step would break these rules, skip it and tell me what you would have done.

## Part A: full review (every round does this)

1. **Attack the plan.** Find what's wrong, missing or risky, in this priority order:
   - Ways generated HTML could escape the sandbox or send data out (the preview frame, the downloaded file, the share link).
   - Ways to beat the spend caps: cookie resets, address rotation, reservation races, retries charging twice, uncertain billing.
   - Abuse: phishing look-alikes, harassment "gifts", illegal or hateful content, crypto-mining, using my site to host scams.
   - Prompt injection through what readers type or their "what broke" reports.
   - Facts in section 2 that are wrong or out of date as of December 2026. Give a source.
   - Places a total beginner would get stuck, quit, or finish without learning anything they could use elsewhere.
   - Legal, policy and privacy gaps: age, region, retention, takedowns, provider terms.
   - Accessibility gaps.
   - Running it as one person with a day job: monitoring, alerts, incidents.
   - What won't fit in 2 days, and what to cut or reorder.

   For each finding give: severity (critical, high, medium, low), the section number, a concrete scenario where it goes wrong, evidence or a URL with its date, and the smallest fix.

2. **Extend the research.** List products, open-source projects, Hugging Face Spaces, papers or forum threads about teaching complete beginners to vibe code that section 4 missed. For each give a URL, a date, and the one lesson that would change the plan.

3. **Check the prompting.** Sections 6.9 and 7.5 set prompting rules for Claude 5.5 models and Gemini 3.8 Flash. Flag anything wrong or contradicted by a current official guide, with a link.

## Part B: for you specifically

The owner wants this live **Wednesday, Dec 9**, with the full scope, built by **stitching together existing code** (see 6.19, the reuse map) rather than writing it from scratch. Use your strengths on:
- **The stitch plan (6.19, 7.7).** For each reused piece, what breaks when it's lifted into a new Netlify site with Postgres (Netlify DB), Netlify Blobs, background functions and a separate gift site? Name the 5 integration seams most likely to eat Tuesday, and the smallest way to de-risk each one before writing feature code.
- **Is there an off-the-shelf piece we missed?** For example, an open-source single-file-HTML generator UI, a Postgres spend-ledger pattern, or a Netlify starter for background jobs with polling. Give a URL, license and date, and say exactly which file you'd lift.
- **The Fast/Best bake-off (6.17).** The owner kept it in launch scope. What's the minimum honest version that can run Tuesday night and still pick a winner fairly?
- **Anything in section 11 you'd challenge with new evidence.**

## Part C: open questions we still need answered

Answer any you can, with sources:
1. The exact Vertex error status and message when free-trial credit runs out, and when the 90-day trial ends.
2. The minimum prompt length for implicit caching on gemini-3.8-flash.
3. responseSchema size and nesting limits on Vertex for gemini-3.8-flash.
4. Whether a sandboxed iframe's self-navigation (a gift "phoning home") has any browser-level mitigation in December 2026.
5. Whether Google treats a self-declared 18+ gate as enough for the "likely to be accessed by under 18" clause (Cloud Service Specific Terms section 20(d)).
6. The current Netlify limit for a plain synchronous function (not streaming or background).
7. Which Anthropic and other models AWS Bedrock serves in us-east-1 today, and whether Bedrock adds any age or region terms for public apps.

## Rules for your answer
- Don't rewrite the plan and don't praise it. Skip anything that's fine.
- Mark anything you aren't sure of as UNVERIFIED instead of guessing.
- Plain language. I'm not an engineer.
- End with your top 5 changes, ranked, one line each.
