# CONTRACT E5: hosting (Netlify app + dedicated Oracle engine worker)

Steven, Dec 8: "We are getting this done in the next 24 hours and not a fast version. the whole thing." And, on where the engine runs: "I want everything off the oracle box if I'm gonna do this thing for real. protect the blast radius. Make the dedicated container there."

## 1. Shape
- **Builder site and gift site stay on Netlify** (two sites, as planned). The database is the builder site's Netlify DB (Postgres). Everything except `agent_build` jobs (and the Best fix jobs they spawn) runs on Netlify exactly as today.
- **The Oracle box (arm64, 2 cores, 11.9 GB) runs only the Issue 7 engine worker.** Nothing else runs there.
- `ENGINE_REMOTE=1` on Netlify: a Best job is queued and never run by a Netlify function. Fast jobs are unchanged.

## 2. The engine worker (`bin/engine-worker.mjs`, a systemd service on Oracle)
- Connects to the builder DB with its own Postgres role (`i7_worker`) that can read and write only `jobs`, `reservations`, the ledger tables, `versions`/bundle tables, `incidents`, `kill_switch` and engine state. No other table.
- Claims Best jobs with the existing claim (queued, or running with a stale heartbeat), **one at a time**, heartbeats every 15 s, and runs them through `createEngine` with `ENGINE=openhands` (or `opencode`, set by env), the metering gateway on the worker host, and the same ledger. The reader's approved `maxMicros`, the 30 calls, 12 minutes, 3 GiB, 256 PIDs and every v3 sandbox rule hold unchanged.
- Results (state, events, bundle files) are written to the DB the same way the in-process engine writes them, so status, preview, share and download work with no change on Netlify.
- Respects the kill switch and the four server-side pause switches before every claim and between engine steps.
- A worker that dies leaves a stale heartbeat; the next claim resumes or fails the job per the v3 durability rules, and the reader is charged only what was metered.
- Images: `i7-openhands` and `i7-opencode` built for arm64 on Oracle, pinned by digest in the worker's config.
- Provider key lives only in the worker's env file (root 600). The containers still hold no key.

## 3. Host tripwires (CONTRACT v3 section 9, now real)
- Decoy files on Oracle (fake cloud credentials, fake SSH key, fake `.env` beside the gateway) with unique canaries, watched by fanotify or auditd. Any read records an incident and sets the kill switch.
- The loopback honey endpoint runs on Oracle.

## 4. Uploads on Netlify
- Netlify rejects request bodies over about 6 MB, so the v5 upload limit becomes **6 MB per file** on the live site (413 with a plain message above it). The 100 KB extracted-text total is unchanged.

## 5. Proof
- Hidden acceptance tests for the worker are written before the code: claim exclusivity with two workers, one-at-a-time, heartbeat and stale-claim recovery, kill switch honored, DB role limits, results visible through the unchanged HTTP API, `ENGINE_REMOTE=1` never running Best on the app side.
- Before launch: one real Best build end to end through the deployed app (Netlify app, Oracle worker), and the one-time real-engine red team (CONTRACT v3 section 11.6), both under the eval caps.

## 6. Pinned details (test hooks, Dec 8)
- The worker starts as `node bin/engine-worker.mjs` (no arguments) and runs until SIGTERM. It reads the database from `DATABASE_URL` (`I7_WORKER_DATABASE_URL` may override it in production). It accepts `ENGINE=fake` and the fake provider env exactly like the app does (CONTRACT_V3_HOOKS), with its own `ENGINE_DATA_DIR`; results go through the DB only.
- Staleness: a running job whose heartbeat is older than 60 s may be claimed by another worker.
- The pause switches a worker honors: the kill switch and `pause_generation`. A pause turned on mid-job lets the current job finish; a kill switch stops it.
- The worker's DB role may also read `projects` and `visitors` for `guard()`, read-only.
- The 6 MB upload limit applies in every environment, including the dev server.
