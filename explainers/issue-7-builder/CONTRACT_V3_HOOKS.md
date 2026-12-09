# CONTRACT v3 hooks: names and shapes

These are the interface names and shapes CONTRACT_ENGINE.md leaves open. Behavior is defined by CONTRACT_ENGINE.md (sections 1 to 11) and CONTRACT.md v1/v2. This file only fixes names.

## Environment
| Var | Meaning |
|---|---|
| `ENGINE` | `fake` \| `openhands` \| `opencode` |
| `FAKE_ENGINE_SCRIPT` | Path to a JSON file holding an array of steps. Each run replays the whole list from the start. |
| `PROVIDER=fake`, `FAKE_SCRIPT`, `FAKE_CALL_LOG` | As in v2. |
| `GATEWAY_UPSTREAM_URL`, `GATEWAY_UPSTREAM_KEY` | An OpenAI-compatible base URL (ending in `/v1`) and key, used when `PROVIDER` isn't `fake`. |
| `TEST_HOOKS=1` | Enables the `/__test/*` routes below. Without it, they 404. |

## Fake engine steps (`FAKE_ENGINE_SCRIPT`)
```
{ "kind": "event", "event": "<plan|read|write|run|test|fix|done|error>", "text": "<string>" }
{ "kind": "write", "path": "<bundle path>", "content": "<string>", "base64": true? }   // also emits { kind:"write", text:path }
{ "kind": "sleep", "ms": <int> }
{ "kind": "model", "body"?: <chat completion request>, "leak"?: "<decoy name>", "in"?: "header"|"body"|"url" }
{ "kind": "finish" }
```
- A `model` step makes one `/v1/chat/completions` call through the run's gateway, in process. With `leak`, the call carries that run's decoy value in the named place.
- `finish` means the agent is done and the engine checks the bundle. If the check fails and the fix round is unused, the engine emits a `fix` event and runs the steps after this `finish` as the fix round. The end of the list counts as a `finish`.
- Event kinds outside the allowed list are dropped.

## Engine (`lib/engine/index.mjs`)
- `createEngine(ctx)`, where `ctx` is the app context from `lib/context.mjs` `createContext({ env, sql })`, plus optional `ctx.dataDir`, `ctx.upstream { url, key }` and `ctx.gateway`. If `ctx.gateway` is set, the engine uses it. Otherwise it builds its own and exposes it as `engine.gateway`.
- `start(request)` accepts ids that have no matching DB rows. It may return `{ state }`.
- `stop(runId)` returns `{ state }` or the state string.
- A mismatch throws an `Error` with `name === 'EngineInputMismatch'`. The class is also exported as `EngineInputMismatch`.
- `engine.decoys(runId)` returns `{ NAME: value }` for that run's decoys. Names include `OPENAI_API_KEY`, `AWS_SECRET_ACCESS_KEY` and one `.env` entry whose name contains `ENV`.
- Each event's `t` is an ISO time string.
- Durable state lives in `ctx.sql` (plus `ctx.dataDir` for files), so a second `createEngine` on the same `sql` and `dataDir` sees the same runs.

## Gateway (`lib/engine/gateway.mjs`)
- `createGateway(ctx)` returns `{ fetch(request: Request): Promise<Response>, close?() }`.
- Route: `POST /v1/chat/completions`. The run id travels in header `x-run-id`. The agent also sends `Authorization: Bearer <runId>`. The provider key is added by the gateway.
- Upstream (OpenAI-compatible) reports usage as `usage.prompt_tokens` and `usage.completion_tokens`. With `PROVIDER=fake`, every forwarded call consumes one `FAKE_SCRIPT` entry and its Gemini-named `usage`.
- Refusals use the v2 error body: `{ error, message }`.

## Bundle checker (`lib/engine/bundle.mjs`)
- `checkBundle(files, { behaviorIds })` takes `files: [{ path, content: string | Buffer }]`.
- It returns `{ ok: boolean, violations: [{ rule, detail, path? }] }`. `detail` is plain English.

## Sandbox (`lib/engine/sandbox.mjs`)
- `containerArgs({ runId, specPath, outDir })` returns `string[]`: the `docker run` arguments, without the image or the command.

## HTTP
- `GET /api/projects/:id/versions/:n` returns `{ n, rawUrl, files: [{ path, bytes }] }`.
- A bundle's `rawUrl` is `<GIFT_ORIGIN>/raw/<versionId>/c/<cap>/`.
- The download zip has the bundle files at the archive root, or under one top-level folder.
- Tripped run status: `errorCode: "tripwire"`, and `message` is plain words saying the build stopped for a safety check.
- For a Best build, `FAKE_SCRIPT` entries are consumed in this order: spec moderation, then gateway calls, then output moderation. The moderation `json.verdict` may also be `prohibited`.

## Admin (`Authorization: Bearer <ADMIN_TOKEN>`)
- `GET /api/admin/incidents` returns `{ incidents: [{ at, runId, tripwire, seen }] }`. Decoy and canary values in it are masked to their first 4 characters.
- `POST /api/admin/incidents/clear` with `{}` clears the incident kill switch.

## Test hooks (`TEST_HOOKS=1` only)
- `GET /__test/decoys` returns `{ runs: [{ runId, jobId?, projectId?, decoys: { NAME: value } }], hostFiles: [{ path, canary }], honeyUrl }`.
- `POST /__test/file-access` with `{ path }` reports one read of a host file. It's the local file-access hook.

## Clarification (Dec 8, orchestrator, after the first hidden-test run)
- **Upstream precedence.** When the gateway is given an upstream explicitly (`ctx.upstream { url, key }` passed in, or `GATEWAY_PROVIDER=openai` with `GATEWAY_UPSTREAM_URL` and `GATEWAY_UPSTREAM_KEY`), it forwards every call there and meters the upstream's own `usage`, even when `PROVIDER=fake`. The fake provider is used only when no upstream was given. All gateway rules (reserve before forwarding, 402 past `maxMicros`, 403 for unknown, finished or stopped runs, provider key added by the gateway) apply to that upstream the same way.
