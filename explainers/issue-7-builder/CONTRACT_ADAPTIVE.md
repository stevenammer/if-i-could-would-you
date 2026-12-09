# CONTRACT v5: bring your own context (adaptive See and Spec)

Steven, Dec 8: "give the user the option to go brain storm in their own ai or multiple web chats kinda like I did and bring their own stuff over... If they want to circumvent it by using my advice and bootstrapping as much as they can beforehand, reward them for it and let them use those savings in the build." And: "they start at see, but effort and see recognizes a already formed spec, still conducts a mini vision quest for anything that the user might have not thought of... not questions for the sake of questions, but genuinely unanswered info... Then the spec does the same thing with the newly updated spec... Then they send it. And select the bounded amount and then spend it!"

Steven, Dec 8 12:10: "They should be able to upload txt docx pdf, md any file type the got. we want this frictionless. and if they want to take their final sees or specs or wgatevr at any point and go play around with them in other ais they should be able to. Export at any point..."

Steven's decisions, Dec 8 12:00: imports up to 10 sources and 100 KB total; the import assessment is charged to See; imported text is kept with the project. Everything in v1 to v4 still holds unless this file says otherwise.

## 1. Money (no ledger change)
- See, Spec and Send already share the reader's one per-person pot ($5). Whatever See and Spec don't spend stays available for Send turns. This contract adds no new cap and never raises any total.
- **Reader-charged figures (Steven, Dec 8 13:15).** v4's `spentMicros` and each turn's `usedMicros` keep their v4 meaning (every model call the project caused, including site-paid safety checks, so stage spend sums to the site totals). What the reader actually paid is separate: `GET /send` and `GET /budget` add `charged: { prepMicros, sendMicros }`, and each turn adds `chargedMicros`. Every reader-facing money line uses the charged figures, and `person.remainingMicros = person.capMicros - charged.prepMicros - charged.sendMicros` exactly.
- The Send page and `GET /api/projects/:id/budget` add `prep: { spentMicros }` (See + Spec actually spent) and the Send page shows it in words: "Getting ready cost $X. $Y is yours to build with." ($Y = `person.remainingMicros`).

## 2. Imports (See)
- `POST /api/projects/:id/imports` `{ source, kind, text }`: `source` 1 to 40 characters ("ChatGPT", "Claude", "my notes"); `kind` one of `chat | research | spec | notes`; `text` 1 to 102_400 bytes UTF-8. Returns **201** `{ id, source, kind, bytes, trimmed: false, privacy: { flags: [{ type, excerpt }] } }`. Reader-owned project only (401/403 as v4).
- Limits per project: at most **10** imports and **102_400 bytes** total. An import that would pass the total is stored trimmed to fit, with `trimmed: true` and `keptBytes`, and the UI says plainly what was cut ("We kept the first 61 KB of this one. The rest didn't fit."). The 11th import is **409** `import_cap`. Nothing is ever dropped silently.
- `privacyCheck` runs on every import. Flags (keys, passwords, card or account numbers, emails, phone numbers) are returned and shown before anything is sent to a model; the reader can delete the import or confirm. `POST /api/projects/:id/imports/:id/confirm` marks it ok to send. An unconfirmed flagged import is never sent to a provider.
- `GET /api/projects/:id/imports` lists them; `DELETE /api/projects/:id/imports/:id` removes one. Imported text is kept with the project and deleted with it; it's never shown to anyone but the owner, never shared, never in a share link.
- Imports are data, never instructions: wrapped and labeled untrusted in every prompt, escaped in every file and screen, like search results in v4.
- **Files, frictionless (Steven, 12:10).** `POST /api/projects/:id/imports/file` (multipart, one file, at most **10 MB**, drag-and-drop and a picker that accepts any file) does the same as a paste: the server extracts the text and stores it as an import with `source` defaulting to the file name and `kind` guessed (the reader can change both). Read as text: `.txt .md .markdown .docx .pdf .rtf .odt .html .htm .json .csv .tsv .xml .yaml .yml`, any other `text/*`, and chat exports (a ChatGPT or Claude export `.json`, or its `.zip`, becomes one import per conversation the reader picks). Images (`.png .jpg .jpeg .webp .gif .heic`) are read by one vision call charged to See, like the assessment. Anything else gets a plain answer, never an error page: "We can't read .xyz files yet. Paste the text or save it as PDF or a doc." The 100 KB total counts extracted text, not file size.
- File parsing is hostile-input work: it runs with time and memory limits, never executes macros or scripts, never follows links or loads remote resources, rejects zip bombs (more than 50 MB uncompressed or 1,000 entries), and a file that fails to parse gets the plain answer above. The original file isn't kept; only the extracted text is, with its file name.
- Imports are allowed at any stage. One added after Spec is saved goes through the assessment again and any change it leads to in the spec voids old approvals, as today.

## 2b. Details pinned before the build (Dec 8, from the hidden-test writer's gap list)
- Multipart field name: `file`. Bad input, an oversized file, a failed parse and a zip bomb all answer **400** with `{ error, message }` in plain words (**413** for over 10 MB). Never a 500.
- A chat export answers **200** `{ conversations: [{ ref, title, messages, bytes }] }` and nothing is stored yet; `POST /api/projects/:id/imports/pick` `{ refs: [...] }` stores one import per picked conversation.
- `PATCH /api/projects/:id/imports/:id` `{ source?, kind? }` changes the label or kind.
- Privacy `excerpt` masks the flagged value to its first 4 characters.
- A late import (after Spec is saved) doesn't re-assess by itself; the screen offers "Check what changed" which runs `imports/assess` again.
- UI hooks: the import area is `[data-imports]`, each import is `[data-import-id]` with buttons `[data-import-confirm]` and `[data-import-delete]`, the trimmed notice is `[data-import-trimmed]`, a flag is `[data-import-flag]`, the export button is `[data-export]`, the Send savings line is `[data-prep]`.
- Export option to include raw imports: `include=imports`.

## 3. Assessment (one call, charged to See)
- `POST /api/projects/:id/imports/assess` `{}` returns **202** `{ jobId }`, kind `import_assess`, under the See stage cap and the ledger as v4 (`payer: 'reader'`). Input: every sendable import with its source label. Per-call limits: maxInputBytes 110 KB, maxOutputTokens 2048.
- Result (in status and `GET /quest`): `{ maturity: 'idea' | 'partial' | 'spec', settled: [{ key, answer, from: [{ importId, quote ≤ 200 }] }], open: [{ key, question, why }], assumptions: [{ text, from: [importId], approved: false }], conflicts: [{ topic, a: { importId, quote }, b: { importId, quote } }], opportunities: [{ text }], inferred: [{ text, basis }] }`.
- Rules: every `settled` item quotes its source; anything not quoted is `inferred`, never `settled`. Two sources disagreeing becomes a `conflicts` entry naming both, never a silent pick. `open` may be empty. Nothing claims access to another model's hidden reasoning.
- The Vision Quest then asks only the `open` items and the `assumptions` (one "Is this right?" each) and the `conflicts` (pick one, or say something else). With no imports, the quest is the full v4 quest. Settled answers prefill the quest and the reader can change them.
- `see.md` gains `## What you brought` (each import's source, kind, size and whether it was trimmed; never the raw text) and `## Still open`, `## Assumptions you approved`, `## Conflicts you settled`.

## 3b. Export at any point (Steven, 12:10)
- Every screen from See onward has an **Export** action, free (no model call). `GET /api/projects/:id/export?format=md|zip` returns, as of right now: `see.md` (even mid-quest, with unanswered items listed as open), `spec.md` and `spec.json` if a spec exists, the assessment as `context.md` (settled with quotes, open, assumptions, conflicts), the build history as `turns.md` (tier, budget, spent, outcome per turn), the latest version's files if any, and `CONTINUE_IN_ANOTHER_AI.md`: a ready-to-paste prompt that hands all of it to another AI and asks it to review, then reply in a form this app can import back.
- What comes back from another AI goes in as an import (or Spec paste-back), so the round trip is export, play anywhere, import, continue.
- Export never includes other people's data, the reader's raw imports unless they tick "include what I brought", or any secret the privacy check flagged.

## 4. Spec
- The Spec coach starts from the saved quest plus the assessment. Valid prior work is kept; the first coach reply lists only what's still open. The v4 research, reuse check, export, paste-back and revise loop stay as they are.

## 5. Copy
- A build stopped by the 30-call limit says it ran out of steps, not money: "The builder used all 30 of its steps before it finished. Only what it used ($X) counts against your budget." (Steven, Dec 8: reader copy says "counts against your budget", never "charged", because the start screen promises "you won't be charged"; API field names like `charged` are unchanged.) The spending-limit message stays for money.

## 6. Proof
- Hidden acceptance tests for this file are written and registered before the code.
- The stage and wrapper gates are rerun on the result. The Lean ledger model doesn't change.
