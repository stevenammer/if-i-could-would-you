# CONTRACT E3: engine bake-off (OpenHands vs OpenCode)

Plan, Dec 7: "Bake-off: OpenHands vs OpenCode on 5 of Muse's specs; pick the default from measured quality and $." Everything in CONTRACT_ENGINE.md (v3), CONTRACT_V3_HOOKS.md and CONTRACT_STAGES.md (v4) still holds.

## 1. The OpenCode engine
- `ENGINE=opencode` is a real engine with the same adapter as OpenHands: `createEngine(ctx)` returning `{ start, status, stop }`, same states, same idempotency, same stop fencing, same durability after a restart.
- Same sandbox: the container is started with exactly `docker run ...containerArgs(...) <image> <command>`. The OpenCode image name comes from `OPENCODE_IMAGE` (default: an image built from this repo's own Dockerfile for it, tagged `i7-opencode:<version>`). No provider key inside the container; model calls go only through the run's metering gateway; the gateway cap, 402, 403, tripwire and kill-switch rules apply unchanged.
- Same model and limits as OpenHands for a fair test: the gateway's configured model, 30 calls, 12 minutes wall clock, 3 GiB, 256 PIDs.
- Same bundle rules and one automatic fix round.
- Honest events: every `events` entry maps to a real OpenCode action (plan, read, write, run, test, fix, done, error). No invented lines.
- An OpenCode failure to start (image missing, bad output) ends the run `failed` with `error.code = 'engine_unavailable'` or `'engine_error'`, and the reader is charged only what the gateway metered.

## 2. The bake-off harness
- `node bin/bakeoff.mjs --engines openhands,opencode --specs s31,s33,s35,s36,s38 --cap-usd 4 --out bakeoff/<stamp>/` runs each spec once per engine through the real engine adapter (not the HTTP app), sequentially, one container at a time.
- Specs come from `BAKEOFF_SPECS` (a JSON file in Muse's format, a list of objects with `id`, `title`, `for_whom`, `moment`, `look`, `words_to_include`, `out_of_scope`, and so on).
- Hard stop: before each run, if the metered total plus that run's `maxMicros` would pass `--cap-usd`, the harness stops and records the remaining runs as `skipped_cap`. The total comes from gateway metering only.
- Per run it records, in `results.json`: `engine`, `specId`, `state`, `error.code`, `micros` (metered), `calls`, `wallMs`, `files` (count and bytes), `bundleOk`, and the quality checks below. Plus `report.md`, a plain-English table with a recommendation.
- Quality checks (automated, in Chromium, the gift sandbox headers): the bundle loads with no console errors in its first 5 s; every `words_to_include` string is visible; at least one interactive control responds to a click (the DOM changes); nothing reaches the network; a screenshot saved per run.
- Recommendation rule: the engine with more runs passing every quality check wins; a tie goes to the lower median `micros`; a tie there goes to lower median `wallMs`. The report states the rule and the numbers.
- With `ENGINE`-level fakes (`--fake`), the harness runs end to end with no Docker and no network, using the fake engine, so it is testable for free.
