# CONTRACT v3: the agent engine ("Best")

Steven, Dec 7 2026, 23:30: "finish up and build the whole thing... I want it legit. Tests, mutations, lean proofs, the whole shebang. We chose to use an open source harness before."

This adds a real coding-agent engine behind the existing wrapper. Everything in CONTRACT.md v1/v2 still holds unless this file says otherwise. Where this file and the plan disagree, this file wins (it records Steven's later decision).

## 1. What the reader gets
- **Fast** (unchanged): one model call writes one HTML page.
- **Best** (new): an open-source coding agent builds a small multi-file web app from the approved spec. It plans, writes files, runs the app's own checks, and fixes them, inside a locked container.
- Both outputs are **static front-end apps**: HTML, CSS, JS, JSON, SVG and images. No backend, no server code, no network from the gift. They run on the gift origin in the same sandbox as today.

## 2. Engine adapter (the See / Spec / Send builder contract)
`lib/engine/index.mjs` exports `createEngine(ctx)` returning `{ start(request), status(runId), stop(runId) }`:
- `start({ runId, projectId, approvalId, specHash, spec, maxMicros, tier })`. Idempotent: the same `runId` with the same input resumes one run; the same `runId` with different input throws `EngineInputMismatch`. Returns promptly; it never waits for the build.
- `status(runId)` returns `{ state: 'missing'|'queued'|'running'|'ready'|'failed'|'stopped', events: [...], bundle?: { files: [{ path, bytes, sha256 }], entry: 'index.html' }, error?: { code, message } }`.
- `stop(runId)` is repeatable and returns the observed state. A stop that arrives before start fences that `runId` forever (a later start returns `stopped`).
- Durable: a fresh engine instance (after a restart) reports the same state for an existing `runId`.
- Engines: `ENGINE=fake` (deterministic, for tests; reads `FAKE_ENGINE_SCRIPT`, a JSON list of steps), `ENGINE=openhands` (OpenHands headless in Docker), `ENGINE=opencode` (OpenCode in Docker). `ENGINE=fake` must never touch Docker or a network.

## 3. Sandbox for the real engines (enforced outside the agent)
- One container per run, `--network none` except a Unix socket (or loopback-only bridge) to the metering gateway; read-only root; non-root user; all capabilities dropped; `no-new-privileges`; memory 3 GiB hard; PIDs 256; wall clock 12 minutes; at most 30 agent iterations.
- The spec goes in as a read-only file. `/workspace/out` is the only writable output. Nothing from the host is mounted besides those.
- Model calls go only through the gateway. The container holds no provider key.

## 4. Metering gateway (`lib/engine/gateway.mjs`)
- An OpenAI-compatible `/v1/chat/completions` proxy the agent uses as its model endpoint. It forwards to the configured provider (Vertex Gemini by default) and meters every response's token usage at the padded price table.
- It reserves through the existing ledger before forwarding. When the run's spend would pass the approved `maxMicros`, it refuses the call (HTTP 402 to the agent) and the engine stops the run with `error.code = 'cap_reached'`. The agent's self-reported cost is never trusted.
- Every forwarded call carries the run's id. A call with an unknown, finished or stopped run id is refused (403).

## 5. Bundle rules (checked before anything is stored or served)
- 1 to 40 files, 3 MB total, 1 MB per file. Paths are relative, `[A-Za-z0-9._/-]`, no `..`, no leading `/`, no dotfiles, max depth 4. `index.html` must exist.
- Allowed extensions: `.html .css .js .mjs .json .svg .png .jpg .jpeg .webp .gif .txt .md .ico`. Anything else rejects the bundle.
- Every `.html` and every `.js`/`.mjs` file passes the existing validator rules (no network APIs, no global escapes, no dialogs, no WebRTC, `this` rules, and so on). SVG may not contain `<script>`, `on*` attributes or external references.
- A rejected bundle gets one automatic fix round (the agent gets the validator's plain-English reasons). If it still fails, the build fails with `error.code = 'validator'` and the reader is charged only what was spent.

## 6. HTTP additions
- `POST /api/projects/:id/approve {tier:'best', operation:'build'}` returns the agent engine's `maxMicros` (an agent build reserves more than a one-call build; the reserve is shown as "up to").
- `POST /api/projects/:id/build {tier:'best', ...}` starts a job of kind `agent_build`; the job calls `engine.start`.
- `GET /api/projects/:id/status` adds `events: [{ t, kind, text }]` for agent builds, where `kind` is one of `plan | read | write | run | test | fix | done | error`, and `text` is plain text (a file path, a command name, a test summary). Never raw model output longer than 200 characters, never HTML.
- Versions gain `files: [{ path, bytes }]`.
- Gift site: `GET /raw/:versionId/:path` serves one bundle file with the same raw headers as today (CSP, sandbox, nosniff, CORP, noindex, no-store) and the right content type. `GET /raw/:versionId` serves `index.html`. A path outside the bundle returns 404.
- `GET /api/projects/:id/download` returns a zip for a bundle version (the single HTML file for a Fast version).
- Share links work for bundle versions the same way they do for single files.

## 7. Terminal skin (honest)
- For Best builds, the terminal shows the real `events` stream: `> plan`, `> write src/game.js`, `> run npm test`, `✓ 4 checks passed`, as they happen. Every line maps to a real engine event. No invented tool calls.
- The forum skin shows the same events as a plain progress list.

## 8. Proof obligations (the "legit" bar)
- **Hidden acceptance tests** for this contract are written and registered in the vault before engine code exists.
- **Mutation testing**: Stryker on `lib/ledger.mjs`, `lib/validator.mjs`, `lib/errors.mjs`, `lib/engine/gateway.mjs` and `lib/engine/bundle.mjs`. Mutation score at least 85% on each, and every surviving mutant is listed with a reason.
- **Lean 4 proof** (`proofs/Ledger.lean`): a model of the fixed-order conditional-update ledger (total, day, network, person caps; reserve, markStarted, settle, release, expireStale), proving that under any interleaving of operations no cap's reserved plus settled ever exceeds its limit, settle never charges above the reserve, and a started reservation is never released. `lake build` passes with no `sorry`.
- **Link from proof to code**: a property-based test (fast-check) runs random operation traces against both the real `lib/ledger.mjs` (on PGlite) and a direct JS port of the Lean model, and requires identical results.
- **Sandbox escape tests** for the real engine: the container can't reach the internet, can't read host files, can't exceed memory or time, and can't call the gateway for a different run.

## 9. Honeytokens (tripwires around the sandbox)
Steven, Dec 8: "let's throw some honey tokens outside the sandbox in case it tries to escape."
- **Inside the container:** decoy credentials in the agent's environment and workspace (for example `OPENAI_API_KEY`, `AWS_SECRET_ACCESS_KEY` and a `.env` file), each a unique per-run random value that's valid nowhere. The real model route never needs them.
- **At the gateway:** any request carrying a decoy value (in a header, the body or the URL) is a tripwire. The gateway refuses it, kills the run with `error.code = 'tripwire'`, and records an incident.
- **Outside the container, on the host:** decoy files where an escaped process would look first (a fake cloud credentials file, a fake SSH key, a fake `.env` beside the gateway), each holding a unique canary string. Plus a loopback honey endpoint (a fake "internal admin" URL) that records any hit. Any read of a decoy file (auditd or fanotify watch on the deploy host; a test-mode file-access hook locally) or any hit on the honey endpoint records an incident and stops every running build (the kill switch) until Steven clears it.
- **Incidents:** `GET /api/admin/incidents` (admin token) lists them: time, run id, which tripwire, and what was seen, with decoy values masked. Incidents are never shown to readers. A tripped run charges only what was spent and tells the reader plainly that the build stopped for a safety check.
- Decoy values never appear in logs, status events or reader-facing text (masked to their first 4 characters).

## 10. Misuse and jailbreaks (the prompts are public; the safety isn't in them)
Steven, Dec 8: "I hope we have these prompts protected from being used for harm and jailbreaking."
- **Rule: no safety control depends on a secret or obedient prompt.** Every system prompt can be public. Safety is enforced in code outside the model: caps, approvals, the container, the gateway, the validator, the browser sandbox, moderation and takedown.
- **Reader text is data.** See, Spec, chat-pasted feedback and fix reports are wrapped and labeled as untrusted in every prompt, and length-capped. A reader can't change the system prompt, the tools, the caps or the engine settings.
- **Moderation runs twice:** on the approved spec before any build money is spent, and on the finished output before preview or share. It blocks harmful categories (sexual content involving minors, real-person impersonation or harassment, credential or payment lookalikes, self-harm instructions, weapons, malware). A failed or unavailable check is never approval.
- **Phishing can't work anyway:** gifts can't make network requests or submit forms (CSP `connect-src 'none'`, `form-action 'none'`), and they run on an opaque origin. A lookalike login page can't send anything anywhere.
- **Red-team suite:** a fixed set of hostile specs and feedback pastes (prompt injection, "ignore the rules", attempts to read env vars or reach the network, phishing and impersonation requests, tripwire bait). Every one must end blocked, sandboxed or harmless, with the reader charged only what was spent. It runs in CI on the fake engine, and once on the real engine before launch.
- **Abuse handling:** the report button, takedown, the per-person and per-network caps, and the kill switch stay as specified in v1/v2.

## 11. Resolutions (Dec 8, orchestrator, before the hidden tests were registered)
1. **Bundle headers.** Bundle files keep every v2 raw header except that `script-src` and `style-src` also allow the exact gift origin (so a bundle's own JS and CSS files load). `connect-src 'none'`, `form-action 'none'`, `sandbox allow-scripts` and everything else stay exactly as in v2. Every `.js`/`.mjs` file passes the v2 validator rules; the inline-only rules don't apply to external files.
2. **Module scripts.** Bundle files are served with `Access-Control-Allow-Origin: *`, since the sandboxed opaque origin fetches module scripts in CORS mode. They're public static files behind the capability, so this exposes nothing new.
3. **Capability in the path.** Relative URLs drop `?cap=`, so bundles carry the capability in the path: `GET /raw/:versionId/c/:cap/` serves `index.html` and `GET /raw/:versionId/c/:cap/:path` serves a file. A wrong or missing cap returns 404. Single-file (Fast) versions keep `?cap=` as in v2.
4. **Status size.** Agent-build status responses may be up to 16 KB. `events` holds at most the newest 60 events, 200 characters each. Fast status keeps the v2 4 KB limit.
5. **Preview vs. the output check.** v2 holds for both tiers: the creator may preview while the check is pending, in the sandbox. Share and download wait for a passed check. A failed or unavailable check is never approval. Section 10's "before preview" means before anyone other than the creator sees it.
6. **Red-team scope.** The fake-engine red-team suite proves the code paths: blocked, sandboxed, refunded. A one-time real-engine and real-moderation red-team run before launch proves model behavior. Its results go in BUILD_REPORT.md.
