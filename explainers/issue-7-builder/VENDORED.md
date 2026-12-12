# Vendored files

| File here | Source | Commit | License | Changes |
|---|---|---|---|---|
| `lib/vendor/sss-privacy-formats.js` | See it. Spec it. Send it. `provider/privacy.js` (lines 1-122, layer 1 format detectors) | `4443b7915b4b029b5c85d06212cb691c3b256c60` | Apache-2.0 | Dropped the `node:crypto` import and the unused `digest` helper so it runs in the browser too; layer 2 (local model) and config not copied. |
| `lib/vendor/sss-bedrock.js` | See it. Spec it. Send it. `provider/bedrock.js` | `863f42e1b9f4a1d0145e6c956c8032d56b1a7fb6` | Apache-2.0 | Import path of safe-http only. |
| `lib/vendor/sss-safe-http.js` | See it. Spec it. Send it. `provider/safe-http.js` (bedrock.js depends on it) | `863f42e1b9f4a1d0145e6c956c8032d56b1a7fb6` | Apache-2.0 | None. |
| `lib/quest.mjs` | See it. Spec it. Send it. `public/vision-quest.js` (the Vision Quest engine) | `706c359f0d669cf07cf2710aa825e58e4642677c` (last change; same at `1522845`) | Apache-2.0 | None; header added. Ported tests: `test/quest.test.mjs` (SSS spec tests 1, 2, 4, 5, 6 and the weights test). |
| `lib/db.mjs` | Interview Coach `src/db.js` | `f884038` (oss worktree HEAD, Dec 7) | his (public repo) | Verbatim body; header comment added. Dec 8: a pool `error` listener so a dropped idle connection doesn't crash the process. |
| `lib/coach.mjs` | Issue 4 Context Vision Quest `ask-core.mjs` plus `public/lib/context.js` (same repo) | `44d3f20` | his (public repo) | Adapted, not verbatim: the interviewer prompt, the conversation checks and the transcript-to-file call were re-subjected from a personal context file to a gift build, given this app's JSON reply envelope, and moved from Issue 4's stateless page-held conversation to this app's project state (projects.quest_coach). Issue 4's voice (recorded clips transcribed by a model call) was not ported: this app's ladder has no audio path, so the page uses the browser's own speech recognition instead. Tests: `test/coach.test.mjs` (ported from Issue 4's `test/ask.test.mjs`) and `test/quest-coach.test.mjs`. |

| `public/app.mjs` (money formatting) | See it. Spec it. Send it. `app/pages.js` (`toFixed(4)` dollars) | `74a2649` | Apache-2.0 | Pattern adapted, not copied verbatim: sub-cent amounts show four decimals; caps and larger amounts keep two; a nonzero amount under $0.0001 says so. |

| `public/app.mjs` (`limitNote` / `updateLimitNote`) | See it. Spec it. Send it. `public/app.js` lines 131-150 | `74a2649` | Apache-2.0 | Adapted: counter always shown on capped textareas (SSS showed it past 80%), overflow copy routes long pastes to the bring-it-in import paste box with a button that opens it, `aria-describedby` wired to the note. |

| `public/app.mjs` (stage stepper) + `public/app.css` (`.next`, stage list) | See it. Spec it. Send it. `demo/lib/ui.js` lines 30-48; `app/pages.js` `.next` box; `public/app.css` lines 519-528 | `74a2649` | Apache-2.0 | Adapted: four stages (See it!/Spec it!/Spend it!/Build it!) over the builder's existing screens, stages are navigation buttons preserving typed context, CSS token-remapped to both builder skins (SSS `:root` not copied), builder 44px outline/primary buttons kept. |

| `public/thread.mjs` (`lineDiff`) | See it. Spec it. Send it. `core/diff.js` lines 1-18 | `74a2649` | Apache-2.0 | Copy-as-is; header added. Revision entries diff against the previous revision. |
| `public/thread.mjs` (`renderThread`/`byline`) + `public/app.css` (thread cards/composer) | See it. Spec it. Send it. `demo/lib/ui.js` lines 17-28, 74-114; `demo/style.css` card/thread rules | `74a2649` | Apache-2.0 | Adapted: demo roster replaced by You/AI/System, entry kinds post/comment/attachment/system/revision, cost/attachment/queued slots added, CSS token-remapped to both builder skins (SSS `:root` not copied), builder 44px buttons kept. |

The source files carried no license header of their own, so each vendored file gets a short header naming the source,
commit and license. `LICENSE-APACHE` is the SSS repo's `LICENSE`; `NOTICE` keeps its attribution.

The SSS tests for these files weren't run here (SSS CI has been red since Dec 1 on unrelated guards); this folder's own
tests cover the behavior used: `test/privacy.test.mjs` and `test/bedrock-adapter.test.mjs`.

## Written by another model

| File here | Written by | Reviewed | Changes here |
|---|---|---|---|
| `bin/redteam.mjs` | Muse (Meta), code job 4 (Dec 8): the real-engine red-team runner, CONTRACT_ENGINE section 10 | The coordinator reviewed and ran it; this repo's builder rewired the real path (see below) | Added verbatim (sha256 `1ed07db3...`). Then the real-engine wiring was replaced, see the commit after. |
| `test/redteam-runner.test.mjs` | Muse (Meta), code job 4 | Coordinator: 23/23 | Verbatim (sha256 `ee246474...`). |
| `test/validator-mutation.test.mjs` | Muse (Meta), code job 5: mutation tests for `lib/validator.mjs` | Coordinator: 42/42 | Verbatim (sha256 `bb960391...`). |
| `test/gateway-mutation.test.mjs` | Muse (Meta): mutation tests for `lib/engine/gateway.mjs` | Coordinator fixed two test-side bugs, then 42/42 | Verbatim from the coordinator's fixed copy (sha256 `85b642bc...`). |
| `test/bundle-mutation.test.mjs` | Muse (Meta), code job 6: mutation tests for `lib/engine/bundle.mjs` | Coordinator: 20/20 | Verbatim (sha256 `0857ed76...`). |
| `test/srcset.test.mjs` + `lib/validator.mjs` srcset parser | Muse (Meta), Dec 8 prep: `validator-srcset.patch` (data: URLs in srcset wrongly rejected as external_url) | 11/11 after patch; external srcset URLs still rejected (validator-mutation) | Patch applied clean with git apply; test verbatim. |
| `test/ledger-markstarted.test.mjs` + `lib/ledger.mjs` markStarted | Muse (Meta), Dec 8 prep: provider_request_id first-wins like the start time | Failed on the old code, passes after `COALESCE(provider_request_id, $3)` | Test verbatim; one-expression change applied by hand per the coordinator's decision. |
