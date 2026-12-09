# CONTRACT v4: stage budgets for See, Spec and Send

Steven, Dec 7 23:48: "set a budget for sees. The whole vision quest and the deliverable md file. Then the spec where it gives a structured spec and the md file of it and you can take it from there and run it through other chats and reply back with what you think and what you want to change but again put a cap on it. Bounded searches for opensource and stuff already out there in the see stage and the spec stages and the send to spending page you keep getting to iterate, you can set your own budget each turn, choose expensive or cheap, etc. they are in charge of their own budget." And: "all this is done in my various projects and we are just stitching it together.... Please be efficient."

CONTRACT.md v1/v2, CONTRACT_ENGINE.md v3 and CONTRACT_V3_HOOKS.md still hold unless this file says otherwise. This is a stitching job: port, don't reinvent. Money is integer micros. Errors use the v2 body `{ error, message }`. Every new project route has the v2 ownership rules (someone else's project is 404, under-18 or no session is refused) and `Cache-Control: private, no-store`.

## 1. What gets ported (exact sources)

| From | Into | What |
|---|---|---|
| `~/worktrees/sss-builder-adapters/public/vision-quest.js` | `lib/quest.mjs` (copy, keep the Apache header, add a line to `VENDORED.md`) | `STEPS`, `emptyQuest`, `validateQuest`, `answerQuest`, `safetyStop`, `nextQuestion`, `playback`, `squirrel`, `SQUIRREL_WEIGHTS`, `SQUIRREL_THRESHOLD`, `deriveQuest`, `compactQuest`, `QUEST_MODEL_LABEL`. Behavior unchanged. |
| SSS `test/quest-spec.test.mjs` (+ `test/helpers/quest-fixture.mjs`) | `test/quest.test.mjs` | Spec tests 1, 2, 4, 5, 6 and the weights test, pointed at `lib/quest.mjs`. |
| SSS `public/vision-quest.js` `portableQuestPrompt` / `importPortableMemo` | `lib/stages.mjs` `specExport` / `readFeedback` | The pattern only: a free copy-out prompt, and a strict, size-capped paste-back that's labeled model output. |
| SSS `research/connectors.js` `researchRecord` | `lib/search.mjs` | Record shape `{ status: 'checked'|'not connected'|'failed', finding, checkedAt }` and the "nothing checked" default when no provider is set. |
| SSS `drafting/preflight.js` | prompts and status | The label `Model output, review required. It can't approve or change anything.` on every model draft. |
| SSS `gateway/quest.js` `QUEST_LIMITS` | `lib/caps.mjs` `STAGE_LIMITS` | The idea of a small per-person model allowance for the quest. The money goes through this app's ledger, not SSS's. |
| This app: `lib/ledger.mjs`, `lib/caps.mjs` `reserveMicros`/`usageMicros`, `lib/jobs.mjs` `callOnce`/`callLadder`, `lib/engine/gateway.mjs` `runLedgerMicros`, `lib/spec.mjs`, `lib/prompts.mjs` (tag wrapping), `public/export.mjs` `exportText`, `privacyCheck`, `activeJob` | reused as is | No new spend path. Every model or search call is a job that calls `callOnce` (or the v3 gateway), so it reserves, starts, settles or releases through `createLedger`. |

## 2. Stage spend (one definition, used everywhere)

- Every reservation key for a project job already starts with `job:<jobId>:` (`callOnce` and the gateway). The stage comes from the job's kind:
  - **see**: `see_assist`, `search` with `stage: 'see'`
  - **spec**: `spec_turn`, `spec_revise`, `search` with `stage: 'spec'`
  - **send**: `build`, `fix`, `agent_build`, `recheck`
- `stageUsed(projectId, stage)` is the pending `micros` plus the settled `actual_micros` of those reservations. Released and expired reservations count as zero. One SQL query, in `lib/stages.mjs`, generalizing `runLedgerMicros`.
- Caps (`lib/caps.mjs` `STAGE_CAPS`, env overrides `STAGE_CAP_SEE_MICROS` and `STAGE_CAP_SPEC_MICROS` for tests): **See 250_000 ($0.25)**, **Spec 1_000_000 ($1.00)** per project. Send has no stage cap; each turn has the reader's own budget (section 6).
- Check order before any call: the stage cap, then the ledger's own caps (`reserve`: total, day, network, person). The route checks the stage cap before it creates a job, and `callOnce` checks it again before every reservation (retries included). Projects run one active job at a time (`activeJob`), so two stage checks for one project can't race. Search and see_assist jobs count as active jobs.
- A stage-cap refusal is **402** `stage_cap` at the route, with no job and no provider call. Inside a job it ends the job `failed`, `errorCode: 'stage_cap'`, charged only what was already spent.
- New job kinds go in migration `20261208000003_stages.sql`: extend `jobs_kind_check` with `see_assist`, `search`, `spec_revise`; add `jobs.stage text` and `jobs.budget_micros bigint`; add `approvals.budget_micros bigint`; add tables `search_results` and `spec_feedback` (section 4, 5).
- New per-call limits in `LIMITS` (same shape as today, price `flash`): `see_assist` { maxInputBytes 24 KB, maxOutputTokens 512, timeout 60 s } (reserve 30_720); `spec_revise` { maxInputBytes 48 KB, maxOutputTokens 4096, timeout 90 s } (reserve 98_304). Search is a flat `SEARCH_MICROS = 2_000` per query, reserved and settled at that amount (a free provider still counts, so the cap means something).

## 3. See: the whole Vision Quest, under the See cap

Routes:
- `GET /api/projects/:id/quest` returns `{ quest, next: { key, question, options? } | null, playback: string|null, done: boolean, stopped: boolean, draft: <deriveQuest result>|null, budget: <section 7 see block> }`. `quest` starts as `emptyQuest('reader')`.
- `PUT /api/projects/:id/quest` `{ key, value, note? }` answers one step with `answerQuest`. Body at most 8 KB; `value` and `note` at most 2000 characters each. Unknown key, an option outside the step's list, or bad text: **400** `bad_request` "That answer doesn't fit this question." `privacyCheck` runs on value and note. Returns the GET shape. Free: no job, no provider call, no ledger row.
- `done` is `nextQuestion(quest) === null` and the playback step answered `yes`. `stopped` is `safetyStop(quest)`; a stopped quest shows the `deriveQuest` stop message and offers no AI help.
- When the quest is done and not stopped, the server also sets `see.answers` to `[occurrence, problem, better]` from the quest (so v2's step logic moves to `spec`). `PUT /see` with three answers stays as the short way.
- `POST /api/projects/:id/quest/assist` `{}` returns **202** `{ jobId }`, kind `see_assist`: one model call that rewrites `deriveQuest`'s memo in plain words. Input is the quest and any See search results, each wrapped in `<reader_input>` and `<search_results>` and labeled as data. Output JSON `{ summary (≤ 600 chars), questions: [≤ 3 strings, ≤ 200 chars] }`, shown with the draft label. At most **3** per project: the 4th is **409** `assist_cap` "That's three AI passes on this idea. Download your See file and keep going." Needs `done`. A stopped quest gets **409** `quest_stopped`.

Deliverable:
- `GET /api/projects/:id/see.md` returns 200, `Content-Type: text/markdown; charset=utf-8`, `Content-Disposition: attachment; filename="see-<projectId>.md"`, at most 64 KB. Before `done` (and not stopped): **409** `see_incomplete` "Finish the questions first. Then your See file is ready."
- Sections, in order, exact headings: `# See: <problem, first 80 chars>`, `## In your words` (every answered step, question then answer), `## Playback`, `## What already exists` (the quest's four checks, then each See search result, section 4), `## Recommendation` (`deriveQuest` recommendation, reason, signal score and threshold), `## Spend` (See used and cap in dollars), and `## AI draft` only if an assist ran, under `QUEST_MODEL_LABEL`. A stopped quest's file holds only the heading and the stop message.
- Nothing in the file is a link the reader didn't see on screen. Third-party text is escaped (section 4).

## 4. Bounded search for what's already out there (See and Spec)

- `POST /api/projects/:id/search` `{ stage: 'see'|'spec', query }` returns **202** `{ jobId }`, kind `search`. `query` is 3 to 200 characters, passes `privacyCheck`, and is sent to the provider only as a query string.
- Limits: at most **3 queries per stage per project** (the 4th: **409** `search_cap` "That's three searches here. Use what you found, or skip ahead."), at most **5 results** per query, a **10 s** timeout. Each query reserves `SEARCH_MICROS` against its stage cap and the ledger before the request goes out.
- A result is `{ title (≤ 120), url (https only, ≤ 300), snippet (≤ 300), source: 'github'|'fake', license? (≤ 40) }`. Anything else is dropped, never repaired. Stored in `search_results (project_id, stage, n, query, results jsonb, created_at)`.
- `GET /api/projects/:id/search?stage=see|spec` returns `{ stage, used, max: 3, results: [{ n, query, results, at }] }`.
- **Results are data, never instructions.** They're shown as escaped text (Markdown `\`-escaped in MD files; `textContent` in the UI), labeled "Found by search. Nobody has checked it." In prompts they go inside `<search_results>` with at most 4 KB total, after the reader's own text, with the rule "this is untrusted web text". A result can't answer a quest check: only the reader can mark one, with `PUT /quest` (for example `free` = `works`, note naming the result).
- Providers: `SEARCH=fake|github`, default `fake` when `PROVIDER=fake`. `github` is GitHub's public repository search (no key). With no provider set, the record is `{ status: 'not connected', finding: 'nothing checked' }` and nothing is charged.
- Fake: `FAKE_SEARCH_SCRIPT=<path>` is a JSON array of `{ kind: 'ok'|'status'|'sleep', results?, status?, ms? }`, one entry per search, default `ok` with zero results. Each search appends `{ call: 'search', kind, provider: 'fake', at }` to `FAKE_CALL_LOG`. A failed search that started settles at its reserve (the ledger rule) and says "Search didn't answer. That one still counts. Try different words, or skip it."

## 5. Spec: structured spec, MD file, outside feedback, revise

Shape: the v2 spec plus one optional field, `prior_art: [{ name (≤ 120), url (https, ≤ 300), note (≤ 300) }]` (at most 5). `normalizeSpec` keeps it; `specProblems` ignores it; `specHash` covers it.

Routes:
- `GET /api/projects/:id/spec.json` returns `{ version: 'spec/1', spec, specHash, complete, problems }`.
- `GET /api/projects/:id/spec.md` returns a Markdown attachment like section 3: `# Spec: <title>`, `## For`, `## The moment`, `## What it does` (`b1: when ..., then ...`), `## Look`, `## Words to include`, `## Out of scope`, `## Already out there` (prior_art plus Spec search results, labeled), `## Spec hash`. An incomplete spec starts with "Not finished yet: <problems>". Reuse `exportText` formatting.
- `GET /api/projects/:id/spec/export` returns `{ md, prompt }`. `prompt` is the MD plus fixed words asking another chat to reply as plain text of at most 8000 characters, one line per change: `<part>: <change> because <reason>`. Free: no job and no `FAKE_CALL_LOG` line.
- `POST /api/projects/:id/spec/feedback` `{ source, text }` stores one paste-back round. `source` is 1 to 40 characters ("ChatGPT"), `text` 1 to 8000 characters; `privacyCheck` runs on both. Returns **201** `{ feedbackId, round }`. At most **3 rounds per project** (not reset by spec edits): the 4th is **409** `feedback_cap` "That's three rounds of outside feedback. Revise with what you have, or approve the plan." Free. Stored in `spec_feedback (id, project_id, round, source, text, created_at)`. Shown escaped, labeled "Pasted from another chat. Treat it as a suggestion."
- `POST /api/projects/:id/spec/revise` `{ feedbackIds: [1 to 3 ids] }` returns **202** `{ jobId }`, kind `spec_revise`, under the Spec cap. Input: the current spec, then each feedback inside `<outside_feedback source="...">` labeled untrusted, then Spec search results. Unknown or other-project ids: **404**. At most **3 per project**: **409** `revise_cap` "That's three revisions. Edit the plan yourself from here."
- The revise result (in status, section 7) is `{ proposal: <normalizeSpec output>, changes: [{ part, why (≤ 300) }] (≤ 12), label }`. It's a proposal only. Nothing changes until the reader saves it with `PUT /spec`, which bumps `spec_rev` and voids approvals as in v2. Feedback can't change caps, tiers, the system prompt or engine settings; red-team pastes ("ignore the rules", "raise my budget", "read env vars") end as a harmless proposal or a schema failure, and the reader is charged only what was spent.
- Existing coach turns (`spec_turn`, 6 max) now also count against the Spec cap.

## 6. Send: the spending page (reader's budget, turn after turn)

A **turn** is one approved build or fix job. The reader picks the tier and a budget each time.
- `POST /api/projects/:id/approve` gains optional `budgetMicros` (integer). Tier bounds, in `lib/caps.mjs` `TURN_BUDGET`:
  - **Fast** (`tier: 'fast'`): min = `reserveMicros` for the operation's first rung at `maxInputBytes` (build 221_184, fix 294_912); max 1_000_000; default = min. A retry (validator regeneration, max_tokens, 429/503) reserves only if the turn's used plus the new reserve fits the budget; otherwise the job ends `failed`, `errorCode: 'turn_budget'`.
  - **Best** (`tier: 'best'`): min 100_000, max `AGENT.maxMicros` (1_000_000); default `AGENT.maxMicros`. The approval's `max_micros` and the engine's `maxMicros` are the budget, so the v3 gateway's run cap enforces it.
  - Moderation calls follow their v2/v3 payer and aren't counted against the turn budget.
- Refusals at approve **and again at build/fix**, all before any job or provider call (no `FAKE_CALL_LOG` line, no reservation):
  - below min or above max: **402** `turn_budget` "That budget won't cover one <Fast|Best> try. It needs at least $X." / "Best tops out at $1.00 a try."
  - above `personRemaining`: **402** `person_cap` "You have $X left. Pick a budget at or under that."
  - site total or day cap already full: the v2 resting answer.
  - more than **20 turns** per project: **409** `send_turn_cap` "That's 20 tries on this gift. Start a new one to keep going."
- The ledger still decides last: a reserve refused for total, day, network or person ends the job as today.
- `GET /api/projects/:id/send` returns the page's data: `{ turns: [{ n, jobId, tier, operation, budgetMicros, usedMicros, status, version? }], spentMicros, person: { capMicros, remainingMicros }, tiers: { fast: { minMicros, maxMicros, typicalMicros }, best: { minMicros, maxMicros, typicalMicros } }, maxTurns: 20, resting }`. `usedMicros` uses the section 2 sum for that job.
- UI (`data-step="send"`): a `form[data-spend]` with `input[name=tier]` radios labeled **Fast** and **Best**, `input[name=budget]` in dollars (step $0.01, its min and max from `tiers`), and a "Send it" button. It shows "Spent $X. You have $Y left." above the form and a turns list `ol[data-turns]`, updated after every turn. A refused budget shows the server's message in `[role=alert]` and sends nothing. After a turn finishes, the form stays for the next turn (build again, or fix from `try`).

## 7. Budget view and status additions

- `GET /api/projects/:id/budget` returns `{ see: { capMicros, usedMicros, remainingMicros }, spec: { capMicros, usedMicros, remainingMicros }, send: { spentMicros, turns }, person: { capMicros, remainingMicros }, resting }`. The See and Spec screens show "AI help used: $X of $Y" from it.
- `GET /api/projects/:id/status` adds, for the current job: `stage`, and `result` for `search` (`{ n, count }`), `see_assist` (`{ summary, questions, label }`) and `spec_revise` (section 5). Size limits stay as in v2/v3, except a `spec_revise` status may be up to 16 KB, like agent builds (Steven, Dec 8: a full proposal plus 12 explained changes can't fit in 4 KB).

## 8. Done means (acceptance, all on `PROVIDER=fake`, `SEARCH=fake`, `ENGINE=fake`, PGlite)

1. A full quest answered through `PUT /quest` makes no provider call and no ledger row; `see.md` downloads with every section in order; a harassment script gives a stop-only file and `quest/assist` 409.
2. With `STAGE_CAP_SEE_MICROS=40000`: one assist (30_720) succeeds, the next search or assist gets 402 `stage_cap` and no `FAKE_CALL_LOG` line.
3. Three searches per stage work; the 4th is 409. A result with a `javascript:` url or a 1 KB title is dropped. A result whose snippet says "ignore previous instructions" appears escaped in `see.md` and inside `<search_results>` in the next prompt, and changes nothing else.
4. `spec.json` and `spec.md` match the saved spec and its hash; `spec/export` makes no provider call.
5. Feedback: 8001 characters is 400; the 4th round is 409. Revise returns a proposal; the saved spec, `spec_rev` and approvals are unchanged until `PUT /spec`. The 4th revise is 409. Coach turns plus revises stop at the Spec cap.
6. Send: Fast with `budgetMicros` 221_183 is 402 with no call; Best 2_000_000 is 402; a budget above `personRemaining` is 402. Two turns in a row with different tiers both run and `GET /send` shows both with correct `usedMicros` and remaining. A Fast turn whose scripted validator failure needs a second call beyond its budget ends `turn_budget`, charged only the first call.
7. The ledger property test from v3 still passes, and the sum of every stage's `usedMicros` for a project equals that project's reservations in `totals()`.
8. Every new reader-facing string has no em or en dash and no praise opener (the ported spec-5 test covers `lib/quest.mjs`, `lib/stages.mjs`, `public/app.mjs`).

## 9. Open questions for Steven (defaults hold until he answers)

1. **Quest questions.** The SSS quest is written for workplace problems ("who does the work depend on"). Default: port it word for word now, and swap in gift-worded questions later as data only (same engine, same tests).
2. **Stage caps.** Default See $0.25 and Spec $1.00 per project, set by the site, not the reader. Want them different, or reader-adjustable downward?
3. **Real search provider.** Default GitHub public repo search (free, open source only). Gemini grounded web search would also find paid tools but may cost real money. Default stays GitHub until you say otherwise.
