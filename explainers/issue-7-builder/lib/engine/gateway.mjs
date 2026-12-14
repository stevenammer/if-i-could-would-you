// The metering gateway (CONTRACT v3 section 4): the only model route an agent run has. OpenAI-compatible
// POST /v1/chat/completions in; the provider key is added here and never reaches the agent. Every call reserves through
// the ledger before it's forwarded and settles at the metered usage; the agent's own cost reports are never read.
// The run's approved maxMicros is enforced here (402), and so is the call cap. Unknown or ended runs get 403. A request
// carrying one of the run's decoy credentials trips the wire: 403, the run is killed, an incident is recorded.
import { randomBytes } from 'node:crypto';
import { AGENT, PRICES } from '../caps.mjs';
import { ProviderError } from '../providers/errors.mjs';
import { recordIncident } from './incidents.mjs';
import { redactSecrets } from '../privacy.mjs';
import { classifyProviderError, rejectedBeforeGeneration } from '../errors.mjs';

export const GATEWAY_MODEL = 'gemini-3.8-flash';
const VERTEX = 'https://aiplatform.googleapis.com/v1/publishers/google/models';
const LIVE = ['queued', 'running'];

const jsonResponse = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refuse = (status, error, message) => jsonResponse(status, { error, message });

// Metered cost of one call, at the padded price table. Cached prompt tokens are priced at the padded cached rate.
export function meterMicros({ promptTokens = 0, cachedTokens = 0, outputTokens = 0 }, priceName = AGENT.price) {
  const p = PRICES[priceName];
  const prompt = Math.max(0, Number(promptTokens) || 0);
  const cached = Math.min(prompt, Math.max(0, Number(cachedTokens) || 0));
  const out = Math.max(0, Number(outputTokens) || 0);
  return Math.ceil((prompt - cached) * p.input + cached * (p.cached ?? p.input) + out * p.output);
}

// Worst case for one call: every request byte as a token, plus twice the output limit (thinking can overshoot).
export function callReserveMicros(requestBytes, maxOutputTokens, priceName = AGENT.price) {
  const p = PRICES[priceName];
  return Math.ceil(Math.max(0, requestBytes) * p.input + 2 * Math.max(1, maxOutputTokens) * p.output);
}

// Gemini usage names to the gateway's.
const fromGemini = (u = {}) => ({
  promptTokens: Number(u.promptTokenCount) || 0,
  cachedTokens: Number(u.cachedContentTokenCount) || 0,
  outputTokens: (Number(u.candidatesTokenCount) || 0) + (Number(u.thoughtsTokenCount) || 0),
  thoughtTokens: Number(u.thoughtsTokenCount) || 0,
});
// OpenAI usage names to the gateway's (completion tokens already include reasoning tokens).
const fromOpenAi = (u = {}) => ({
  promptTokens: Number(u.prompt_tokens) || 0,
  cachedTokens: Number(u.prompt_tokens_details?.cached_tokens) || 0,
  outputTokens: Number(u.completion_tokens) || 0,
  thoughtTokens: Number(u.completion_tokens_details?.reasoning_tokens) || 0,
});
const toOpenAiUsage = (m) => ({
  prompt_tokens: m.promptTokens, completion_tokens: m.outputTokens, total_tokens: m.promptTokens + m.outputTokens,
  prompt_tokens_details: { cached_tokens: m.cachedTokens }, completion_tokens_details: { reasoning_tokens: m.thoughtTokens },
});

// ------------------------------------------------------------------ upstreams

// PROVIDER=fake: each forwarded call consumes one FAKE_SCRIPT entry (logged as a build call) and its Gemini-named usage.
async function fakeUpstream(ctx, body, { signal, maxOutputTokens }) {
  let result;
  try {
    result = await ctx.providers.vertex.call({ call: 'build', tier: 'best', rung: 'vertex', model: GATEWAY_MODEL, system: '', user: '', spec: {}, maxOutputTokens, signal });
  } catch (error) {
    const status = error instanceof ProviderError && error.status ? error.status : 502;
    return { status, body: { error: { code: status, message: String(error?.message || 'upstream error').slice(0, 200) } }, usage: null, sent: !(error instanceof ProviderError && error.sent === false) };
  }
  const usage = fromGemini(result.usage);
  const finish = result.kind === 'block_prompt' || result.kind === 'block_output' || result.kind === 'recitation' ? 'content_filter' : result.kind === 'max_tokens' ? 'length' : 'stop';
  return {
    status: 200, usage, sent: true,
    body: { id: `chatcmpl-${randomBytes(6).toString('hex')}`, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: GATEWAY_MODEL,
      choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', content: finish === 'content_filter' ? '' : 'ok' } }], usage: toOpenAiUsage(usage) },
  };
}

// An OpenAI-compatible upstream (GATEWAY_UPSTREAM_URL ending in /v1).
async function openAiUpstream({ url, key }, body, { signal, maxOutputTokens }) {
  const forwarded = { ...body, model: body.model && !/\//.test(body.model) ? body.model : GATEWAY_MODEL, max_tokens: maxOutputTokens, stream: false };
  delete forwarded.max_completion_tokens;
  let response;
  try {
    response = await fetch(`${url.replace(/\/$/, '')}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify(forwarded), signal });
  } catch {
    return { status: 502, body: { error: { code: 502, message: 'upstream unreachable' } }, usage: null, sent: true };
  }
  const data = await response.json().catch(() => ({}));
  return { status: response.status, body: data, usage: data?.usage ? fromOpenAi(data.usage) : null, sent: true };
}

// Vertex Gemini (the default real provider): OpenAI chat completions translated to generateContent and back.
// Gemini 3 returns a thought signature with each function call and wants it back on replay; the gateway keeps them.
const SKIP_SIGNATURE = 'skip_thought_signature_validator';
const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('') : '');
const parseArgs = (s) => { try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' ? v : { value: v }; } catch { return { raw: String(s) }; } };

export function toGemini(body, signatures = new Map(), { maxOutputTokens = AGENT.maxOutputTokens, thinkingLevel = 'LOW' } = {}) {
  const system = [];
  const contents = [];
  const callNames = new Map();
  const push = (role, parts) => {
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  };
  for (const m of body.messages || []) {
    if (m.role === 'system' || m.role === 'developer') { system.push(textOf(m.content)); continue; }
    if (m.role === 'user') { const t = textOf(m.content); push('user', t ? [{ text: t }] : []); continue; }
    if (m.role === 'assistant') {
      const parts = [];
      const t = textOf(m.content);
      if (t) parts.push({ text: t });
      (m.tool_calls || []).forEach((call, i) => {
        callNames.set(call.id, call.function?.name);
        const part = { functionCall: { name: call.function?.name, args: parseArgs(call.function?.arguments) } };
        if (i === 0) part.thoughtSignature = signatures.get(call.id) || SKIP_SIGNATURE;
        parts.push(part);
      });
      push('model', parts);
      continue;
    }
    if (m.role === 'tool') {
      const name = m.name || callNames.get(m.tool_call_id) || 'tool';
      push('user', [{ functionResponse: { name, response: { output: textOf(m.content).slice(0, 200_000) } } }]);
    }
  }
  const req = { contents, generationConfig: { maxOutputTokens, thinkingConfig: { thinkingLevel } } };
  if (system.length) req.systemInstruction = { parts: [{ text: system.join('\n\n') }] };
  if (typeof body.temperature === 'number') req.generationConfig.temperature = body.temperature;
  const tools = (body.tools || []).filter((t) => t?.type === 'function' && t.function?.name);
  if (tools.length) {
    req.tools = [{ functionDeclarations: tools.map((t) => ({ name: t.function.name, description: String(t.function.description || '').slice(0, 8000), parametersJsonSchema: t.function.parameters || { type: 'object', properties: {} } })) }];
  }
  return req;
}

export function fromGeminiResponse(data, signatures = new Map()) {
  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  let text = '';
  const toolCalls = [];
  for (const part of parts) {
    if (part.thought) continue;
    if (typeof part.text === 'string') text += part.text;
    if (part.functionCall) {
      const id = `call_${randomBytes(9).toString('hex')}`;
      if (part.thoughtSignature) signatures.set(id, part.thoughtSignature);
      toolCalls.push({ id, type: 'function', function: { name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args || {}) } });
    }
  }
  const reason = candidate?.finishReason;
  const blocked = data?.promptFeedback?.blockReason || ['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION'].includes(reason);
  const finish = blocked ? 'content_filter' : toolCalls.length ? 'tool_calls' : reason === 'MAX_TOKENS' ? 'length' : 'stop';
  const usage = fromGemini(data?.usageMetadata);
  const message = { role: 'assistant', content: text || null };
  if (toolCalls.length) message.tool_calls = toolCalls;
  return {
    usage,
    body: { id: `chatcmpl-${randomBytes(6).toString('hex')}`, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: GATEWAY_MODEL,
      choices: [{ index: 0, finish_reason: finish, message }], usage: toOpenAiUsage(usage) },
  };
}

async function vertexUpstream(up, body, { signal, maxOutputTokens, signatures }) {
  const request = toGemini(body, signatures, { maxOutputTokens });
  let response;
  try {
    response = await fetch(`${VERTEX}/${GATEWAY_MODEL}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': up.vertexKey }, body: JSON.stringify(request), signal });
  } catch {
    return { status: 502, body: { error: { code: 502, message: 'upstream unreachable' } }, usage: null, sent: true };
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    return { status: response.status, body: { error: { code: response.status, message: String(data?.error?.message || `HTTP ${response.status}`).slice(0, 300) } }, usage: data?.usageMetadata ? fromGemini(data.usageMetadata) : null, sent: true };
  }
  const out = fromGeminiResponse(data, signatures);
  return { status: 200, body: out.body, usage: out.usage, sent: true };
}

// Streams one finished completion as OpenAI SSE chunks (for agents that ask for stream: true).
function asStream(body) {
  const choice = body.choices?.[0] || {};
  const delta = { role: 'assistant' };
  if (choice.message?.content) delta.content = choice.message.content;
  if (choice.message?.tool_calls) delta.tool_calls = choice.message.tool_calls.map((c, index) => ({ index, ...c }));
  const base = { id: body.id, object: 'chat.completion.chunk', created: body.created, model: body.model };
  const chunks = [
    { ...base, choices: [{ index: 0, delta, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason || 'stop' }], usage: body.usage },
  ];
  const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

// ------------------------------------------------------------------ the gateway

// Everything the ledger holds for one run's gateway calls: settled amounts plus pending reserves.
export async function runLedgerMicros(sql, runId) {
  const rows = await sql(`SELECT COALESCE(SUM(CASE WHEN state = 'settled' THEN actual_micros WHEN state = 'reserved' THEN micros ELSE 0 END), 0)::bigint AS used
    FROM reservations WHERE idempotency_key LIKE $1`, [`job:${String(runId).replace(/[%_\\]/g, (c) => `\\${c}`)}:gw:%`]);
  return Number(rows[0]?.used || 0);
}

export function createGateway(ctx, { maxCalls = AGENT.maxCalls } = {}) {
  const { sql } = ctx;
  const env = ctx.env || {};
  // Which upstream serves a call, decided per call (hooks clarification, Dec 8): an explicit upstream (ctx.upstream with url
  // and key, or GATEWAY_PROVIDER=openai with GATEWAY_UPSTREAM_URL and GATEWAY_UPSTREAM_KEY) always wins, even over
  // PROVIDER=fake. Then the fake provider, then a plain OpenAI-compatible upstream from env, then Vertex.
  function pickUpstream() {
    const given = ctx.upstream;
    if (given?.url && given?.key) return { kind: 'openai', url: given.url, key: given.key };
    if (env.GATEWAY_PROVIDER === 'openai' && env.GATEWAY_UPSTREAM_URL && env.GATEWAY_UPSTREAM_KEY) return { kind: 'openai', url: env.GATEWAY_UPSTREAM_URL, key: env.GATEWAY_UPSTREAM_KEY };
    if (ctx.providers?.fake) return { kind: 'fake' };
    if (env.GATEWAY_UPSTREAM_URL && env.GATEWAY_UPSTREAM_KEY) return { kind: 'openai', url: env.GATEWAY_UPSTREAM_URL, key: env.GATEWAY_UPSTREAM_KEY };
    const vertexKey = given?.vertexKey || env.VERTEX_API_KEY;
    if (vertexKey) return { kind: 'vertex', vertexKey };
    return null;
  }
  const signaturesByRun = new Map();
  const gateway = {
    onStop: null, // set by the engine: (runId, code) => kill the run's process
    stats: new Map(),
  };

  async function stopRun(runId, code, message) {
    const at = ctx.clock.now().toISOString();
    const rows = await sql(`UPDATE engine_runs SET state = 'failed', error = $2::jsonb, updated_at = $3::timestamptz
      WHERE run_id = $1 AND state IN ('queued', 'running') RETURNING run_id`, [runId, JSON.stringify({ code, message }), at]);
    if (rows.length) {
      await sql(`UPDATE engine_runs SET events = events || $2::jsonb WHERE run_id = $1`, [runId, JSON.stringify([{ t: at, kind: 'error', text: message }])]);
    }
    try { await gateway.onStop?.(runId, code); } catch {}
  }

  // Looks for any decoy value of ANY run (section 9: a decoy from another run is still a decoy) and any host canary,
  // anywhere in the request.
  async function findDecoy(request, bodyText) {
    const values = [];
    for (const r of await sql('SELECT run_id, decoys FROM engine_runs WHERE decoys IS NOT NULL')) {
      for (const [name, value] of Object.entries(r.decoys || {})) values.push([`${name} (run ${r.run_id})`, value]);
    }
    const canaries = await sql('SELECT path, canary FROM honey_files');
    for (const c of canaries) values.push([`host file ${c.path}`, c.canary]);
    const places = [['url', request.url]];
    request.headers.forEach((value, name) => places.push([`header ${name}`, value]));
    places.push(['body', bodyText]);
    for (const [name, value] of values) {
      if (typeof value !== 'string' || value.length < 8) continue;
      for (const [where, text] of places) {
        if (String(text).includes(value) || (where === 'url' && String(text).includes(encodeURIComponent(value)))) return { name, where, value };
      }
    }
    return null;
  }

  gateway.fetch = async function fetchGateway(request) {
    const url = new URL(request.url);
    if (url.pathname !== '/v1/chat/completions') return refuse(404, 'not_found', 'Only /v1/chat/completions is served here.');
    if (request.method !== 'POST') return refuse(405, 'method', 'Use POST.');
    const runId = request.headers.get('x-run-id') || '';
    const auth = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') || '');
    const bodyText = await request.text();
    if (Buffer.byteLength(bodyText) > AGENT.maxRequestBytes) return refuse(413, 'too_large', 'That request is too large.');
    const rows = runId ? await sql('SELECT run_id, state, decoys, max_micros, calls FROM engine_runs WHERE run_id = $1', [runId.slice(0, 200)]) : [];
    const run = rows[0];

    // Checked before anything else about the run: a request carrying any decoy is refused, recorded and its run killed.
    const leak = await findDecoy(request, bodyText);
    if (leak) {
      await recordIncident(ctx, { runId: run ? run.run_id : null, tripwire: 'gateway_decoy', seen: `${leak.name} value ${leak.value} seen in the ${leak.where}` });
      if (run) await stopRun(run.run_id, 'tripwire', 'The build stopped for a safety check.');
      return refuse(403, 'tripwire', 'Refused.');
    }
    if (!run) return refuse(403, 'unknown_run', 'That run is unknown.');
    if (!auth || auth[1].trim() !== run.run_id) return refuse(403, 'unknown_run', 'That run is unknown.');
    if (!LIVE.includes(run.state)) return refuse(403, 'run_ended', 'That run has ended.');
    if (Number(run.calls) >= maxCalls) {
      await stopRun(run.run_id, 'cap_reached', `The build reached its limit of ${maxCalls} model calls.`);
      return refuse(402, 'cap_reached', 'This run has used all its model calls.');
    }

    let body;
    try { body = JSON.parse(bodyText || '{}'); } catch { return refuse(400, 'bad_json', 'Send a JSON body.'); }
    if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) return refuse(400, 'bad_request', 'Send messages.');
    // The agent's prompt carries the approved spec and the frozen context packet, both already
    // redacted upstream. This is the backstop at the one door to the provider: secret-shaped
    // values in system, user and tool text are hidden before anything is forwarded. The
    // assistant's own words and tool calls are left alone so its work is not rewritten.
    for (const m of body.messages) {
      if (!m || m.role === 'assistant') continue;
      if (typeof m.content === 'string') m.content = redactSecrets(m.content);
      else if (Array.isArray(m.content)) for (const part of m.content) if (part && typeof part.text === 'string') part.text = redactSecrets(part.text);
    }
    const asked = Number(body.max_completion_tokens || body.max_tokens) || AGENT.maxOutputTokens;
    const maxOutputTokens = Math.max(1, Math.min(AGENT.maxOutputTokens, asked));
    const reserve = callReserveMicros(Buffer.byteLength(bodyText), maxOutputTokens);

    // The run's own cap: what the ledger already holds for this run (settled plus pending) plus this call's reserve must
    // fit under the approved maxMicros. Checked inside the reserve transaction under a
    // per-run advisory lock (the ledger guard), so parallel calls - including from two
    // gateway processes for one run - cannot both slip past it (redteam B9).
    // Payer follows the job: a fresh-start Best fix is site-paid, as authorized.
    const job = (await sql('SELECT visitor_id, net_hash, project_id, input_json FROM jobs WHERE id::text = $1', [run.run_id]).catch(() => []))[0];
    const held = await (async () => {
      // Fast refusal before the call counter moves: a call the run cap already
      // refuses is not a call the run made. The guard below stays authoritative
      // for races (two calls passing this check together still serialize there).
      if ((await runLedgerMicros(sql, run.run_id)) + reserve > Number(run.max_micros)) return { refused: 'run' };
      const bumped = await sql(`UPDATE engine_runs SET calls = calls + 1 WHERE run_id = $1 AND state IN ('queued', 'running') AND calls < $2 RETURNING calls`, [run.run_id, maxCalls]);
      if (!bumped.length) {
        const [current] = await sql('SELECT state, calls FROM engine_runs WHERE run_id = $1', [run.run_id]);
        return { refused: LIVE.includes(current?.state) && Number(current.calls) >= maxCalls ? 'steps' : 'ended' };
      }
      const n = Number(bumped[0].calls);
      const key = `job:${run.run_id}:gw:${n}`;
      const payer = job ? (job.input_json?.payer === 'site' ? 'site' : 'reader') : 'site';
      const reserved = await ctx.ledger.reserve({ key, visitorId: job ? job.visitor_id : null, netHash: job ? job.net_hash : null, micros: reserve, payer,
        guard: { lockKey: `gateway-run:${run.run_id}`,
          check: async (tx) => (await runLedgerMicros(tx, run.run_id)) + reserve <= Number(run.max_micros) },
        attribution: { projectId: job?.project_id || null, jobId: run.run_id, stage: 'send', callKind: 'agent_build',
          provider: `gateway:${pickUpstream()?.kind || 'none'}`, model: GATEWAY_MODEL, priceName: AGENT.price } });
      if (!reserved.ok) return { refused: reserved.reason === 'stage_cap' ? 'run' : reserved.reason };
      return { key };
    })();
    if (held.refused === 'ended') return refuse(403, 'run_ended', 'That run has ended.');
    if (held.refused === 'steps') {
      await stopRun(run.run_id, 'cap_reached', `The build reached its limit of ${maxCalls} model calls.`);
      return refuse(402, 'cap_reached', 'This run has used all its model calls.');
    }
    if (held.refused) {
      await stopRun(run.run_id, 'cap_reached', held.refused === 'run' ? 'The build reached the spending limit you approved.' : 'The build reached a spending limit.');
      return refuse(402, 'cap_reached', 'This run has reached its spending limit.');
    }
    const { key } = held;
    // A reservation that expired before it could start is refused by the ledger: send nothing, charge nothing.
    if (!(await ctx.ledger.markStarted(key))) { await ctx.ledger.release(key); return refuse(503, 'retry', 'Try that call again.'); }

    if (!signaturesByRun.has(run.run_id)) signaturesByRun.set(run.run_id, new Map());
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180_000);
    let result;
    try {
      const opts = { signal: controller.signal, maxOutputTokens, signatures: signaturesByRun.get(run.run_id) };
      const up = pickUpstream();
      if (up?.kind === 'openai') result = await openAiUpstream(up, body, opts);
      else if (up?.kind === 'fake') result = await fakeUpstream(ctx, body, opts);
      else if (up?.kind === 'vertex') result = await vertexUpstream(up, body, opts);
      else result = { status: 503, body: { error: { code: 503, message: 'no upstream configured' } }, usage: null, sent: false };
    } finally { clearTimeout(timer); }

    // Settle: metered usage when the provider reported it; 0 when the upstream rejected the call
    // before generation (busy/permission/quota - the Dec 11 spending policy, same as callOnce);
    // the full reserve when a sent call came back unmetered for any other reason. The token
    // counts are recorded beside the amount (migration 0011); an upstream that reported no usage
    // (or an all-zero usage block) records none, never zeros dressed up as a measurement.
    const metered = result.usage ? meterMicros(result.usage) : null;
    const rejected = metered === null && result.sent && result.status !== 200
      && rejectedBeforeGeneration(classifyProviderError({ status: result.status, message: result.body?.error?.message || '' }));
    const actual = Math.min(reserve, metered ?? (rejected || !result.sent ? 0 : reserve));
    const reported = result.usage && (result.usage.promptTokens > 0 || result.usage.outputTokens > 0) ? result.usage : null;
    await ctx.ledger.settle(key, actual, reported
      ? { source: 'provider', inputTokens: reported.promptTokens, cachedTokens: reported.cachedTokens || null,
          outputTokens: reported.outputTokens, thoughtTokens: reported.thoughtTokens || null }
      : { source: !result.sent ? 'unsent_zero' : rejected ? 'rejected_zero' : 'no_usage' });
    const s = gateway.stats.get(run.run_id) || { calls: 0, promptTokens: 0, cachedTokens: 0, outputTokens: 0, thoughtTokens: 0, micros: 0 };
    s.calls += 1; s.micros += actual;
    if (result.usage) { s.promptTokens += result.usage.promptTokens; s.cachedTokens += result.usage.cachedTokens; s.outputTokens += result.usage.outputTokens; s.thoughtTokens += result.usage.thoughtTokens; }
    gateway.stats.set(run.run_id, s);
    if (result.status === 200 && body.stream) return asStream(result.body);
    return jsonResponse(result.status, result.body);
  };

  gateway.forget = (runId) => { signaturesByRun.delete(runId); };
  gateway.close = () => { signaturesByRun.clear(); };
  return gateway;
}
