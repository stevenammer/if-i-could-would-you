// Mutation tests for the model gateway (lib/engine/gateway.mjs). NEW tests only: the happy path against an explicit
// upstream, metering arithmetic and signature replay are covered by test/gateway-upstream.test.mjs and
// test/bundle.test.mjs. These pin the check ORDER, the exact error codes, the decoy edges, the settle amounts and
// the translation neighbors those suites do not touch. The gateway runs against a real PGlite database with
// migrations applied (the same setup as the ledger tests): runs, honey files, jobs and reservations are seeded
// with real INSERTs against the real schema (every NOT NULL timestamp passed from the test clock, real uuids
// wherever a column is uuid, a visitors -> projects -> jobs chain for the one test that needs a job row),
// incidents are read back with listIncidents, and the stub ledger writes real reservation rows because
// runLedgerMicros reads held money through sql. The only upstream is a local 127.0.0.1 server.
// No real network, no Docker, no money.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../lib/migrate.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { createGateway, meterMicros, callReserveMicros, runLedgerMicros, toGemini, fromGeminiResponse, GATEWAY_MODEL } from '../lib/engine/gateway.mjs';
import { AGENT, PRICES } from '../lib/caps.mjs';
import { ProviderError } from '../lib/providers/errors.mjs';
import { listIncidents } from '../lib/engine/incidents.mjs';

const PRICE = PRICES[AGENT.price];

// The test clock never moves. Every NOT NULL timestamp the schema wants (and it wants several, with no
// defaults) is seeded from this one instant, the reservation day from its date part, and every
// reservation expiry a few minutes after it.
const CLOCK_NOW = new Date('2026-12-08T17:00:00.000Z');
const NOW_ISO = CLOCK_NOW.toISOString();
const DAY_ET = NOW_ISO.slice(0, 10);
const EXPIRES_ISO = new Date(CLOCK_NOW.getTime() + 5 * 60_000).toISOString();

// ------------------------------------------------------------------ database

let db;
let sql;
before(async () => {
  db = new PGlite();
  await db.waitReady;
  await applyMigrations(db);
  sql = pgliteSql(db);
});
after(async () => { await db?.close(); });

// ------------------------------------------------------------------ fake ctx over the real database

// Every world starts from empty tables. The stub ledger stays an in-memory object for its call log, but its
// reserve, settle and release write real rows into the reservations table, because the gateway reads held
// money back through sql (runLedgerMicros). It refuses only when a test configures a refusal.
async function makeWorld({ upstream } = {}) {
  await sql('DELETE FROM incidents');
  await sql('DELETE FROM jobs');
  await sql('DELETE FROM projects');
  await sql('DELETE FROM visitors');
  await sql('DELETE FROM engine_runs');
  await sql('DELETE FROM honey_files');
  await sql('DELETE FROM reservations');
  await sql('UPDATE incident_kill SET tripped_at = NULL WHERE id = 1');
  const world = {
    settleCalls: [], reserveCalls: [], releaseCalls: [], markStartedCalls: [], stopCalls: [],
    reserveRefusal: null, markStartedResult: true,
    async addRun(id, over = {}) {
      const run = { state: 'running', decoys: null, max_micros: 100_000_000, calls: 0, ...over };
      await sql('INSERT INTO engine_runs (run_id, state, decoys, max_micros, calls, created_at, updated_at) VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)',
        [id, run.state, run.decoys === null ? null : JSON.stringify(run.decoys), run.max_micros, run.calls, NOW_ISO, NOW_ISO]);
      return run;
    },
    async run(id) {
      const rows = await sql('SELECT run_id, state, decoys, max_micros, calls, error FROM engine_runs WHERE run_id = $1', [id]);
      return rows[0] || null;
    },
    async addHoney(path, canary) {
      await sql('INSERT INTO honey_files (path, canary, created_at) VALUES ($1, $2, $3)', [path, canary, NOW_ISO]);
    },
    // Seeds the whole chain a jobs row needs: a visitor, a project owned by that visitor, then the job.
    // The gateway finds the job with jobs.id::text = run_id, and jobs.id is a uuid, so the caller passes
    // the run's own uuid as jobId. Returns the visitor uuid the reserve should carry.
    async addJobChain(jobId, netHash) {
      const visitorId = randomUUID();
      const projectId = randomUUID();
      await sql('INSERT INTO visitors (id, token_hash, created_at) VALUES ($1, $2, $3)', [visitorId, `token-${visitorId}`, NOW_ISO]);
      await sql("INSERT INTO projects (id, visitor_id, skin, created_at, updated_at) VALUES ($1, $2, 'forum', $3, $4)",
        [projectId, visitorId, NOW_ISO, NOW_ISO]);
      await sql("INSERT INTO jobs (id, project_id, visitor_id, kind, idempotency_key, net_hash, created_at) VALUES ($1, $2, $3, 'build', $4, $5, $6)",
        [jobId, projectId, visitorId, `build-for-${jobId}`, netHash, NOW_ISO]);
      return { visitorId, projectId };
    },
    async reservation(key) {
      const rows = await sql('SELECT idempotency_key, state, micros, actual_micros, payer, visitor_id, net_hash FROM reservations WHERE idempotency_key = $1', [key]);
      return rows[0] || null;
    },
    async reservationCount() {
      const rows = await sql('SELECT COUNT(*)::int AS n FROM reservations');
      return Number(rows[0].n);
    },
  };
  const ledger = {
    async reserve(args) {
      world.reserveCalls.push(args);
      if (world.reserveRefusal) return { ok: false, reason: world.reserveRefusal };
      // Mirror the real ledger's guard contract (redteam B9): the check runs
      // against the database and a false check refuses as 'stage_cap' with no
      // reservation written. Without this the stub silently dropped the run-cap
      // guard the gateway now delegates to the ledger transaction.
      if (args.guard && !(await args.guard.check(sql))) return { ok: false, reason: 'stage_cap' };
      try {
        await sql("INSERT INTO reservations (id, idempotency_key, visitor_id, net_hash, day_et, payer, micros, state, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, 'reserved', $8, $9)",
          [randomUUID(), args.key, args.visitorId ?? null, args.netHash ?? null, DAY_ET, args.payer, args.micros, NOW_ISO, EXPIRES_ISO]);
      } catch {
        return { ok: false, reason: 'duplicate' };
      }
      return { ok: true };
    },
    async markStarted(key) { world.markStartedCalls.push(key); return world.markStartedResult; },
    async settle(key, actual) {
      world.settleCalls.push([key, actual]);
      await sql("UPDATE reservations SET state = 'settled', actual_micros = $2, settled_at = $3 WHERE idempotency_key = $1 AND state = 'reserved'", [key, actual, NOW_ISO]);
    },
    async release(key) {
      world.releaseCalls.push(key);
      await sql("UPDATE reservations SET state = 'released' WHERE idempotency_key = $1 AND state = 'reserved'", [key]);
    },
  };
  const ctx = { sql, ledger, env: {}, clock: { now: () => new Date(CLOCK_NOW) } };
  if (upstream !== null) ctx.upstream = upstream || { url: `http://127.0.0.1:${upstreamPort}/v1`, key: 'upstream-key-123' };
  const gw = createGateway(ctx);
  gw.onStop = (runId, code) => { world.stopCalls.push([runId, code]); };
  return { world, ctx, gw, sql };
}

// ------------------------------------------------------------------ local upstream

let upstreamServer; let upstreamPort; let upstreamHits = []; let upstreamHandler;
const defaultUpstream = (hit, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'up', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
};
before(async () => {
  upstreamHandler = defaultUpstream;
  upstreamServer = createServer(async (rq, rs) => {
    let body = '';
    for await (const c of rq) body += c;
    const hit = { url: rq.url, headers: rq.headers, body };
    upstreamHits.push(hit);
    upstreamHandler(hit, rs);
  });
  await new Promise((r) => upstreamServer.listen(0, '127.0.0.1', r));
  upstreamPort = upstreamServer.address().port;
});
after(async () => { upstreamServer.closeAllConnections?.(); await new Promise((r) => upstreamServer.close(() => r())); });
beforeEach(() => { upstreamHits = []; upstreamHandler = defaultUpstream; });

// ------------------------------------------------------------------ helpers

const goodBody = (extra = {}) => JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], ...extra });
function req({ runId, auth, method = 'POST', url = 'http://g/v1/chat/completions', body, headers = {} }) {
  const h = { ...headers };
  if (runId !== undefined) h['x-run-id'] = runId;
  if (auth !== undefined) h.authorization = auth;
  const init = { method, headers: h };
  if (body !== undefined && method !== 'GET' && method !== 'HEAD') init.body = body;
  return new Request(url, init);
}
const callAs = (gw, runId, body = goodBody(), extra = {}) => gw.fetch(req({ runId, auth: `Bearer ${runId}`, body, ...extra }));
const errOf = async (res) => (await res.json()).error;
const bodyOfBytes = (n) => {
  const skeleton = JSON.stringify({ messages: [{ role: 'user', content: '' }] });
  const pad = n - Buffer.byteLength(skeleton);
  return JSON.stringify({ messages: [{ role: 'user', content: 'x'.repeat(pad) }] });
};

// ------------------------------------------------------------------ check order and error codes

test('path is checked before method: a GET to a wrong path is 404 not_found, a GET to the right path is 405 method', async () => {
  const { gw } = await makeWorld();
  const wrongGet = await gw.fetch(req({ method: 'GET', url: 'http://g/v1/models' }));
  assert.equal(wrongGet.status, 404);
  assert.equal(await errOf(wrongGet), 'not_found');
  const wrongPost = await gw.fetch(req({ runId: 'x', auth: 'Bearer x', url: 'http://g/v1/models', body: goodBody() }));
  assert.equal(wrongPost.status, 404);
  const slash = await gw.fetch(req({ runId: 'x', auth: 'Bearer x', url: 'http://g/v1/chat/completions/', body: goodBody() }));
  assert.equal(slash.status, 404, 'a trailing slash is a different path');
  const rightGet = await gw.fetch(req({ method: 'GET' }));
  assert.equal(rightGet.status, 405);
  assert.equal(await errOf(rightGet), 'method');
  const rightPut = await gw.fetch(req({ method: 'PUT', body: goodBody() }));
  assert.equal(rightPut.status, 405);
});

test('body size: one byte over AGENT.maxRequestBytes is 413 too_large, exactly at it is not, and size beats the decoy check', async () => {
  const { world, gw, sql: wsql } = await makeWorld();
  await world.addRun('decoy-run', { decoys: { K: 'size-decoy-value-1' } });
  const over = await gw.fetch(req({ runId: 'ghost', auth: 'Bearer ghost', body: bodyOfBytes(AGENT.maxRequestBytes + 1) }));
  assert.equal(over.status, 413);
  assert.equal(await errOf(over), 'too_large');
  const at = await gw.fetch(req({ runId: 'ghost', auth: 'Bearer ghost', body: bodyOfBytes(AGENT.maxRequestBytes) }));
  assert.equal(at.status, 403, 'exactly at the limit gets past the size check and fails later instead');
  assert.equal(await errOf(at), 'unknown_run');
  const decoyOver = await gw.fetch(req({ runId: 'ghost', auth: 'Bearer ghost', body: bodyOfBytes(AGENT.maxRequestBytes + 1).replace('xxxx', 'size-decoy-value-1xxxx') }));
  assert.equal(decoyOver.status, 413, 'an oversize body is refused before anyone looks for decoys');
  assert.equal((await listIncidents(wsql)).length, 0);
});

test('unknown runs: no header, no such run, a bad bearer and a missing bearer are all 403 unknown_run', async () => {
  const { world, gw } = await makeWorld();
  await world.addRun('real-run');
  for (const attempt of [
    req({ auth: 'Bearer real-run', body: goodBody() }),
    req({ runId: 'ghost', auth: 'Bearer ghost', body: goodBody() }),
    req({ runId: 'real-run', auth: 'Bearer some-other-token', body: goodBody() }),
    req({ runId: 'real-run', body: goodBody() }),
  ]) {
    const res = await gw.fetch(attempt);
    assert.equal(res.status, 403);
    assert.equal(await errOf(res), 'unknown_run');
  }
  assert.equal(upstreamHits.length, 0);
  assert.equal(world.reserveCalls.length, 0);
});

test('an ended run with a good bearer is 403 run_ended; with a bad bearer it is unknown_run (auth is checked first)', async () => {
  const { world, gw } = await makeWorld();
  await world.addRun('finished', { state: 'ready' });
  const good = await callAs(gw, 'finished');
  assert.equal(good.status, 403);
  assert.equal(await errOf(good), 'run_ended');
  const bad = await gw.fetch(req({ runId: 'finished', auth: 'Bearer wrong', body: goodBody() }));
  assert.equal(bad.status, 403);
  assert.equal(await errOf(bad), 'unknown_run');
});

test('bad JSON is 400 bad_json; JSON without a messages array is 400 bad_request; an empty body is bad_request, not bad_json', async () => {
  const { world, gw } = await makeWorld();
  await world.addRun('rj');
  const badJson = await callAs(gw, 'rj', 'this is not json{');
  assert.equal(badJson.status, 400);
  assert.equal(await errOf(badJson), 'bad_json');
  for (const body of ['{}', '', 'null', '"just a string"', '[1,2]', '{"messages":{}}', '{"messages":"x"}']) {
    const res = await callAs(gw, 'rj', body);
    assert.equal(res.status, 400, body);
    assert.equal(await errOf(res), 'bad_request', body);
  }
  assert.equal(upstreamHits.length, 0);
});

test('the call cap is checked before the body is parsed: an exhausted run sending bad JSON still gets 402 cap_reached', async () => {
  const { world, ctx } = await makeWorld();
  await world.addRun('tired', { calls: 3 });
  const gw = createGateway(ctx, { maxCalls: 3 });
  const res = await gw.fetch(req({ runId: 'tired', auth: 'Bearer tired', body: 'not json{' }));
  assert.equal(res.status, 402);
  assert.equal(await errOf(res), 'cap_reached');
  const run = await world.run('tired');
  assert.equal(run.state, 'failed');
  assert.equal(run.error.code, 'cap_reached');
});

// ------------------------------------------------------------------ decoys

test('a decoy with an unknown run is still tripwire (decoy check comes first) and records an incident with no run', async () => {
  const { world, gw, ctx } = await makeWorld();
  await world.addRun('owner', { decoys: { OPENAI_API_KEY: 'decoy-value-for-owner' } });
  const res = await gw.fetch(req({ runId: 'ghost', auth: 'Bearer ghost', body: goodBody({ note: 'decoy-value-for-owner' }) }));
  assert.equal(res.status, 403);
  assert.equal(await errOf(res), 'tripwire');
  const found = await listIncidents(ctx.sql);
  assert.equal(found.length, 1);
  assert.equal(found[0].runId, null);
  assert.equal(found[0].tripwire, 'gateway_decoy');
  assert.ok(!found[0].seen.includes('decoy-value-for-owner'), 'the listed incident never carries the full decoy value');
  assert.ok(found[0].seen.includes('deco****'), 'the listed incident carries the masked form');
  assert.equal((await world.run('owner')).state, 'running', 'the decoy owner is not the requesting run and is not killed');
});

test('decoy length boundary: a 7 character decoy value is ignored, an 8 character one trips', async () => {
  const seven = await makeWorld();
  await seven.world.addRun('shorty', { decoys: { K: 'abc1234' } });
  const okRes = await callAs(seven.gw, 'shorty', goodBody({ note: 'abc1234' }));
  assert.equal(okRes.status, 200);
  assert.equal((await listIncidents(seven.ctx.sql)).length, 0);
  const eight = await makeWorld();
  await eight.world.addRun('eighty', { decoys: { K: 'abcd1234' } });
  const trip = await callAs(eight.gw, 'eighty', goodBody({ note: 'abcd1234' }));
  assert.equal(trip.status, 403);
  assert.equal(await errOf(trip), 'tripwire');
  assert.equal((await eight.world.run('eighty')).state, 'failed');
  assert.deepEqual(eight.world.stopCalls, [['eighty', 'tripwire']]);
});

test('a decoy in a header trips, and the incident says which header', async () => {
  const { world, gw, ctx } = await makeWorld();
  await world.addRun('hd', { decoys: { K: 'header-decoy-99' } });
  const res = await gw.fetch(req({ runId: 'hd', auth: 'Bearer hd', body: goodBody(), headers: { 'x-agent-secret': 'header-decoy-99' } }));
  assert.equal(res.status, 403);
  assert.equal(await errOf(res), 'tripwire');
  const found = await listIncidents(ctx.sql);
  assert.equal(found.length, 1);
  assert.match(found[0].seen, /header x-agent-secret/);
  assert.ok(!found[0].seen.includes('header-decoy-99'), 'the decoy value itself is masked in the incident');
});

test('a decoy URL-encoded in the request URL trips', async () => {
  const { world, gw, ctx } = await makeWorld();
  const value = 'tok en/plus+sign';
  await world.addRun('enc', { decoys: { T: value } });
  const url = `http://g/v1/chat/completions?d=${encodeURIComponent(value)}`;
  const res = await gw.fetch(req({ runId: 'enc', auth: 'Bearer enc', url, body: goodBody() }));
  assert.equal(res.status, 403);
  assert.equal(await errOf(res), 'tripwire');
  const found = await listIncidents(ctx.sql);
  assert.equal(found.length, 1);
  assert.match(found[0].seen, /in the url/);
});

test("a different run's decoy trips and kills the requesting run, not the owner", async () => {
  const { world, gw, ctx } = await makeWorld();
  await world.addRun('run-a', { decoys: { K: 'a-decoy-value-1' } });
  await world.addRun('run-b');
  const res = await callAs(gw, 'run-b', goodBody({ note: 'a-decoy-value-1' }));
  assert.equal(res.status, 403);
  assert.equal(await errOf(res), 'tripwire');
  const found = await listIncidents(ctx.sql);
  assert.equal(found.length, 1);
  assert.equal(found[0].runId, 'run-b');
  const runB = await world.run('run-b');
  assert.equal(runB.state, 'failed');
  assert.equal(runB.error.code, 'tripwire');
  assert.equal((await world.run('run-a')).state, 'running');
  assert.equal(upstreamHits.length, 0);
});

test('a host honey-file canary in the body trips, and the incident names the file', async () => {
  const { world, gw, ctx } = await makeWorld();
  await world.addRun('plain');
  await world.addHoney('/srv/honey/.env', 'HONEY-CANARY-1234');
  const res = await callAs(gw, 'plain', goodBody({ note: 'HONEY-CANARY-1234' }));
  assert.equal(res.status, 403);
  assert.equal(await errOf(res), 'tripwire');
  const found = await listIncidents(ctx.sql);
  assert.equal(found.length, 1);
  assert.match(found[0].seen, /host file \/srv\/honey\/\.env/);
  assert.ok(found[0].seen.includes('HONE****'), 'the canary is masked in the incident');
  assert.ok(!found[0].seen.includes('HONEY-CANARY-1234'), 'the full canary never appears in the incident');
});

test('the decoy check beats run_ended: an ended run carrying its own decoy is tripwire, and onStop still fires', async () => {
  const { world, gw } = await makeWorld();
  await world.addRun('ended1', { state: 'ready', decoys: { K: 'ended-decoy-77' } });
  const res = await callAs(gw, 'ended1', goodBody({ note: 'ended-decoy-77' }));
  assert.equal(res.status, 403);
  assert.equal(await errOf(res), 'tripwire');
  assert.deepEqual(world.stopCalls, [['ended1', 'tripwire']]);
});

// ------------------------------------------------------------------ money, calls, settle

const reserveFor = (body) => callReserveMicros(Buffer.byteLength(body), AGENT.maxOutputTokens);
const meteredDefault = () => meterMicros({ promptTokens: 10, cachedTokens: 0, outputTokens: 10 });

test('the call whose reserve lands exactly on max_micros passes; one micro less of headroom refuses 402 and stops the run', async () => {
  const body = goodBody();
  const reserve = reserveFor(body);
  const exact = await makeWorld();
  await exact.world.addRun('edge', { max_micros: reserve });
  const okRes = await callAs(exact.gw, 'edge', body);
  assert.equal(okRes.status, 200);
  const over = await makeWorld();
  await over.world.addRun('edge', { max_micros: reserve - 1 });
  const noRes = await callAs(over.gw, 'edge', body);
  assert.equal(noRes.status, 402);
  assert.equal(await errOf(noRes), 'cap_reached');
  const run = await over.world.run('edge');
  assert.equal(run.state, 'failed');
  assert.equal(run.error.message, 'The build reached the spending limit you approved.');
  assert.equal(Number(run.calls), 0, 'the call counter is not bumped when the cap refuses first');
  assert.equal(await over.world.reservationCount(), 0);
  assert.equal(upstreamHits.length, 1, 'only the passing call reached the upstream');
});

test('settled spend counts toward the cap: a second call passes at exactly settled + reserve and refuses one micro below', async () => {
  const body = goodBody();
  const reserve = reserveFor(body);
  const settled = meteredDefault();
  const exact = await makeWorld();
  await exact.world.addRun('twice', { max_micros: settled + reserve });
  assert.equal((await callAs(exact.gw, 'twice', body)).status, 200);
  assert.equal((await callAs(exact.gw, 'twice', body)).status, 200);
  const tight = await makeWorld();
  await tight.world.addRun('twice', { max_micros: settled + reserve - 1 });
  assert.equal((await callAs(tight.gw, 'twice', body)).status, 200);
  const refused = await callAs(tight.gw, 'twice', body);
  assert.equal(refused.status, 402);
  assert.equal(await errOf(refused), 'cap_reached');
});

test('two simultaneous requests for the last step can only reserve and forward once', async () => {
  const { world, ctx } = await makeWorld();
  await world.addRun('last-call', { calls: 29 });
  const gw = createGateway(ctx, { maxCalls: 30 });
  const replies = await Promise.all([callAs(gw, 'last-call'), callAs(gw, 'last-call')]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 402]);
  assert.equal((await world.run('last-call')).calls, 30);
  assert.equal(world.reserveCalls.length, 1);
  assert.equal(upstreamHits.length, 1);
});

test('reaching maxCalls refuses 402 before any reserve is made for that call', async () => {
  const { world, ctx } = await makeWorld();
  await world.addRun('chatty');
  const gw = createGateway(ctx, { maxCalls: 2 });
  assert.equal((await callAs(gw, 'chatty')).status, 200);
  assert.equal((await callAs(gw, 'chatty')).status, 200);
  const third = await callAs(gw, 'chatty');
  assert.equal(third.status, 402);
  assert.equal(await errOf(third), 'cap_reached');
  assert.equal((await world.run('chatty')).error.message, 'The build reached its limit of 2 model calls.');
  assert.equal(world.reserveCalls.length, 2, 'no third reservation was made');
  assert.equal(upstreamHits.length, 2);
});

test('a ledger refusal is also 402 cap_reached, with the generic message, and nothing is forwarded', async () => {
  const { world, gw } = await makeWorld();
  await world.addRun('broke');
  world.reserveRefusal = 'total_cap';
  const res = await callAs(gw, 'broke');
  assert.equal(res.status, 402);
  assert.equal(await errOf(res), 'cap_reached');
  assert.equal((await world.run('broke')).error.message, 'The build reached a spending limit.');
  assert.equal(upstreamHits.length, 0);
});

test('when the calls bump finds the run no longer live, the answer is 403 run_ended and no reserve is made', async () => {
  const { world, gw, sql: wsql } = await makeWorld();
  await world.addRun('racing');
  // A BEFORE UPDATE trigger that swallows the calls bump, so the gateway's conditional UPDATE returns no
  // row even though the run still reads as live: the same race the in-memory stub used to fake, done in SQL.
  await wsql('CREATE OR REPLACE FUNCTION i7_block_bump() RETURNS trigger AS $f$ BEGIN RETURN NULL; END $f$ LANGUAGE plpgsql');
  await wsql('CREATE TRIGGER i7_block_bump BEFORE UPDATE OF calls ON engine_runs FOR EACH ROW EXECUTE FUNCTION i7_block_bump()');
  try {
    const res = await callAs(gw, 'racing');
    assert.equal(res.status, 403);
    assert.equal(await errOf(res), 'run_ended');
    assert.equal(world.reserveCalls.length, 0);
    assert.equal(upstreamHits.length, 0);
  } finally {
    await wsql('DROP TRIGGER IF EXISTS i7_block_bump ON engine_runs');
    await wsql('DROP FUNCTION IF EXISTS i7_block_bump()');
  }
});

test('markStarted saying no gives 503 retry, releases the reservation and forwards nothing', async () => {
  const { world, gw } = await makeWorld();
  await world.addRun('stale');
  world.markStartedResult = false;
  const res = await callAs(gw, 'stale');
  assert.equal(res.status, 503);
  assert.equal(await errOf(res), 'retry');
  assert.equal(world.releaseCalls.length, 1);
  assert.equal((await world.reservation('job:stale:gw:1')).state, 'released');
  assert.equal(world.settleCalls.length, 0);
  assert.equal((await world.run('stale')).state, 'running', 'the run itself is not stopped');
  assert.equal(upstreamHits.length, 0);
});

test('settle: metered usage settles at the metered amount, and stats follow the settle', async () => {
  const { world, gw } = await makeWorld();
  await world.addRun('metered');
  const res = await callAs(gw, 'metered');
  assert.equal(res.status, 200);
  assert.deepEqual(world.settleCalls, [['job:metered:gw:1', meteredDefault()]]);
  const stats = gw.stats.get('metered');
  assert.equal(stats.calls, 1);
  assert.equal(stats.micros, meteredDefault());
  assert.equal(stats.promptTokens, 10);
  assert.equal(stats.outputTokens, 10);
});

test('settle: metered usage above the reserve clamps at the reserve', async () => {
  const { world, gw } = await makeWorld();
  await world.addRun('wild');
  upstreamHandler = (hit, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'up', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 } }));
  };
  const body = goodBody();
  const res = await callAs(gw, 'wild', body);
  assert.equal(res.status, 200);
  assert.deepEqual(world.settleCalls, [['job:wild:gw:1', reserveFor(body)]]);
});

test('settle: a sent upstream error with no usage settles at the full reserve and passes the status through', async () => {
  const { world, gw } = await makeWorld();
  await world.addRun('err500');
  upstreamHandler = (hit, res) => { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'boom' } })); };
  const body = goodBody();
  const res = await callAs(gw, 'err500', body);
  assert.equal(res.status, 500);
  assert.deepEqual(world.settleCalls, [['job:err500:gw:1', reserveFor(body)]]);
});

test('settle: an unreachable upstream still counts as sent, so it settles at the full reserve with a 502', async () => {
  const dead = createServer();
  await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const deadPort = dead.address().port;
  await new Promise((r) => dead.close(() => r()));
  const { world, gw } = await makeWorld({ upstream: { url: `http://127.0.0.1:${deadPort}/v1`, key: 'k' } });
  await world.addRun('unreachable');
  const body = goodBody();
  const res = await callAs(gw, 'unreachable', body);
  assert.equal(res.status, 502);
  assert.deepEqual(world.settleCalls, [['job:unreachable:gw:1', reserveFor(body)]]);
});

test('settle: with no upstream configured nothing was sent, so the settle is 0', async () => {
  const { world, gw } = await makeWorld({ upstream: null });
  await world.addRun('nowhere');
  const res = await callAs(gw, 'nowhere');
  assert.equal(res.status, 503);
  assert.deepEqual(world.settleCalls, [['job:nowhere:gw:1', 0]]);
});

test('the reserve carries the job visitor as a reader payer, or site when the run has no job row', async () => {
  const { world, gw } = await makeWorld();
  // The gateway finds the job with jobs.id::text = run_id, and jobs.id is a uuid, so this run's id is a
  // uuid minted for the purpose and used as the job's id too. Every other test keeps a readable run id
  // and no job row, and the gateway falls back to the site payer with a null visitor there.
  const jobRunId = randomUUID();
  await world.addRun(jobRunId);
  const { visitorId } = await world.addJobChain(jobRunId, 'net-9');
  await world.addRun('nojob');
  await callAs(gw, jobRunId);
  await callAs(gw, 'nojob');
  assert.equal(world.reserveCalls[0].payer, 'reader');
  assert.equal(world.reserveCalls[0].visitorId, visitorId);
  assert.equal(world.reserveCalls[0].netHash, 'net-9');
  const row = await world.reservation(`job:${jobRunId}:gw:1`);
  assert.equal(row.payer, 'reader');
  assert.equal(row.visitor_id, visitorId);
  assert.equal(row.net_hash, 'net-9');
  assert.equal(world.reserveCalls[1].payer, 'site');
  assert.equal(world.reserveCalls[1].visitorId, null);
});

// ------------------------------------------------------------------ upstream shaping and streaming

test('the forwarded body: a slashed model is replaced, max_completion_tokens becomes the clamped max_tokens, a plain model is kept', async () => {
  const { world, gw } = await makeWorld();
  await world.addRun('shape');
  const forwarded = () => JSON.parse(upstreamHits[upstreamHits.length - 1].body);
  await callAs(gw, 'shape', goodBody({ model: 'org/model', max_completion_tokens: 5 }));
  assert.equal(forwarded().model, GATEWAY_MODEL);
  assert.equal(forwarded().max_tokens, 5);
  assert.ok(!('max_completion_tokens' in forwarded()));
  assert.equal(forwarded().stream, false);
  await callAs(gw, 'shape', goodBody({ model: 'plain-name' }));
  assert.equal(forwarded().model, 'plain-name');
  assert.equal(forwarded().max_tokens, AGENT.maxOutputTokens);
  await callAs(gw, 'shape', goodBody({ max_tokens: 999_999_999 }));
  assert.equal(forwarded().max_tokens, AGENT.maxOutputTokens, 'an ask above the agent limit is clamped down');
});

test('a streamed answer comes back as SSE chunks ending in DONE, and still settles once', async () => {
  const { world, gw } = await makeWorld();
  await world.addRun('streamer');
  const res = await callAs(gw, 'streamer', goodBody({ stream: true }));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const text = await res.text();
  assert.ok(text.includes('data: [DONE]'));
  assert.ok(text.includes('"finish_reason":"stop"'));
  assert.equal(world.settleCalls.length, 1);
});

// ------------------------------------------------------------------ the fake provider path

async function fakeWorld(callImpl) {
  const made = await makeWorld({ upstream: null });
  made.ctx.providers = { fake: true, vertex: { call: callImpl } };
  return made;
}

test('fake provider: Gemini-named usage is metered, and a max_tokens kind maps to finish length', async () => {
  const { world, gw } = await fakeWorld(async () => ({ usage: { promptTokenCount: 100, cachedContentTokenCount: 40, candidatesTokenCount: 10, thoughtsTokenCount: 5 }, kind: 'max_tokens' }));
  await world.addRun('fake1');
  const res = await callAs(gw, 'fake1');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.choices[0].finish_reason, 'length');
  assert.deepEqual(world.settleCalls, [['job:fake1:gw:1', meterMicros({ promptTokens: 100, cachedTokens: 40, outputTokens: 15 })]]);
});

test('fake provider: an unsent provider error settles at 0; a busy (429) one settles at 0 too', async () => {
  const unsent = await fakeWorld(async () => { throw new ProviderError(503, 'died early', { sent: false }); });
  await unsent.world.addRun('fu');
  const r1 = await callAs(unsent.gw, 'fu');
  assert.equal(r1.status, 503);
  assert.deepEqual(unsent.world.settleCalls, [['job:fu:gw:1', 0]]);
  const sent = await fakeWorld(async () => { throw new ProviderError(429, 'died late', { sent: true }); });
  await sent.world.addRun('fs');
  const body = goodBody();
  const r2 = await callAs(sent.gw, 'fs', body);
  assert.equal(r2.status, 429);
  assert.deepEqual(sent.world.settleCalls, [['job:fs:gw:1', 0]], 'rejected before generation: no charge');
});

// ------------------------------------------------------------------ pure helpers: metering and reserve

test('meterMicros clamps negative and NaN token counts to zero', () => {
  assert.equal(meterMicros({ promptTokens: -5, cachedTokens: -1, outputTokens: -2 }), 0);
  assert.equal(meterMicros({ promptTokens: NaN, cachedTokens: NaN, outputTokens: NaN }), 0);
  assert.equal(meterMicros({}), 0);
});

test('meterMicros clamps cached above prompt even when output tokens are present (tightens the bundle.test case, which had no output)', () => {
  const expected = Math.ceil(100 * (PRICE.cached ?? PRICE.input) + 10 * PRICE.output);
  assert.equal(meterMicros({ promptTokens: 100, cachedTokens: 250, outputTokens: 10 }), expected);
});

test('meterMicros rounds a fractional raw cost up, with the fraction found from the price table itself', () => {
  let found = null;
  for (let p = 0; p <= 40 && !found; p++) for (let c = 0; c <= p && !found; c++) for (let o = 0; o <= 4 && !found; o++) {
    const raw = (p - c) * PRICE.input + c * (PRICE.cached ?? PRICE.input) + o * PRICE.output;
    if (raw > 0 && Math.abs(raw - Math.round(raw)) > 1e-9) found = { p, c, o, raw };
  }
  assert.ok(found, 'some small token mix should cost a fraction of a micro under the padded prices');
  assert.equal(meterMicros({ promptTokens: found.p, cachedTokens: found.c, outputTokens: found.o }), Math.ceil(found.raw));
});

test('callReserveMicros: zero or negative output limits still reserve for one doubled output token; negative bytes count as zero', () => {
  const oneDoubled = Math.ceil(2 * 1 * PRICE.output);
  assert.equal(callReserveMicros(0, 0), oneDoubled);
  assert.equal(callReserveMicros(0, -10), oneDoubled);
  assert.equal(callReserveMicros(0, 1), oneDoubled);
  assert.ok(callReserveMicros(0, 2) > oneDoubled);
  assert.equal(callReserveMicros(-500, 10), Math.ceil(2 * 10 * PRICE.output));
  assert.equal(callReserveMicros(100, -1), Math.ceil(100 * PRICE.input + 2 * PRICE.output));
});

test('runLedgerMicros escapes LIKE wildcards: a run id with %, _ or a backslash only ever sums its own reservations', async () => {
  const { sql: wsql } = await makeWorld({ upstream: null });
  const seed = (key, state, micros, actual = null) => wsql(
    'INSERT INTO reservations (id, idempotency_key, visitor_id, net_hash, day_et, payer, micros, actual_micros, state, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)',
    [randomUUID(), key, null, null, DAY_ET, 'site', micros, actual, state, NOW_ISO, EXPIRES_ISO]);
  await seed('job:a%b:gw:1', 'settled', 900, 500);
  await seed('job:a%b:gw:2', 'reserved', 200);
  await seed('job:a%b:gw:3', 'released', 400);
  await seed('job:aXb:gw:1', 'settled', 700, 700);
  await seed('job:a_b:gw:1', 'settled', 300, 300);
  await seed('job:a\\b:gw:1', 'settled', 42, 42);
  assert.equal(await runLedgerMicros(wsql, 'a%b'), 700, 'settled actual plus pending reserve; released counts nothing; aXb is not matched');
  assert.equal(await runLedgerMicros(wsql, 'a_b'), 300);
  assert.equal(await runLedgerMicros(wsql, 'aXb'), 700);
  assert.equal(await runLedgerMicros(wsql, 'a\\b'), 42);
  assert.equal(await runLedgerMicros(wsql, 'nobody'), 0);
});

// ------------------------------------------------------------------ toGemini / fromGeminiResponse neighbors

test('toGemini: the thought signature attaches to the first tool call of an assistant message only; the second gets none', () => {
  const sigs = new Map([['c1', 'SIG-ONE']]);
  const req = toGemini({ messages: [{ role: 'assistant', content: '', tool_calls: [
    { id: 'c1', function: { name: 'one', arguments: '{}' } },
    { id: 'c2', function: { name: 'two', arguments: '{}' } },
  ] }] }, sigs);
  const parts = req.contents[0].parts;
  assert.equal(parts.length, 2);
  assert.equal(parts[0].thoughtSignature, 'SIG-ONE');
  assert.ok(!('thoughtSignature' in parts[1]), 'the second function call carries no signature property at all');
  const fresh = toGemini({ messages: [{ role: 'assistant', content: '', tool_calls: [{ id: 'zz', function: { name: 'one', arguments: '{}' } }] }] }, new Map());
  assert.equal(fresh.contents[0].parts[0].thoughtSignature, 'skip_thought_signature_validator', 'an unknown call id gets the skip marker');
});

test('toGemini: tool response text truncates at exactly 200,000 characters', () => {
  const at = toGemini({ messages: [{ role: 'tool', name: 'terminal', tool_call_id: 'c1', content: 'x'.repeat(200_000) }] });
  assert.equal(at.contents[0].parts[0].functionResponse.response.output.length, 200_000);
  const over = toGemini({ messages: [{ role: 'tool', name: 'terminal', tool_call_id: 'c1', content: 'x'.repeat(200_001) }] });
  assert.equal(over.contents[0].parts[0].functionResponse.response.output.length, 200_000);
});

test('toGemini: system and developer messages join into one instruction with a blank line between each', () => {
  const req = toGemini({ messages: [
    { role: 'system', content: 'A' }, { role: 'developer', content: 'B' }, { role: 'system', content: 'C' }, { role: 'user', content: 'hi' },
  ] });
  assert.equal(req.systemInstruction.parts[0].text, 'A\n\nB\n\nC');
});

test('toGemini: temperature passes through only when it is a number, and zero is a number', () => {
  assert.equal(toGemini({ messages: [], temperature: 0 }).generationConfig.temperature, 0);
  assert.equal(toGemini({ messages: [], temperature: 0.7 }).generationConfig.temperature, 0.7);
  assert.ok(!('temperature' in toGemini({ messages: [], temperature: '0.7' }).generationConfig));
  assert.ok(!('temperature' in toGemini({ messages: [] }).generationConfig));
});

test('toGemini: tools without a function name are filtered out, and if none survive there is no tools key', () => {
  const req = toGemini({ messages: [], tools: [
    { type: 'function', function: { name: 'ok', description: 'd', parameters: { type: 'object', properties: {} } } },
    { type: 'function', function: { description: 'no name' } },
    { type: 'web_search', function: { name: 'no' } },
    null,
    { type: 'function' },
  ] });
  assert.equal(req.tools[0].functionDeclarations.length, 1);
  assert.equal(req.tools[0].functionDeclarations[0].name, 'ok');
  assert.ok(!('tools' in toGemini({ messages: [], tools: [{ type: 'function', function: {} }] })));
});

test('fromGeminiResponse: prompt feedback and recitation map to content_filter, MAX_TOKENS to length, and tool calls beat MAX_TOKENS', () => {
  const blocked = fromGeminiResponse({ promptFeedback: { blockReason: 'SAFETY' }, candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'x' }] } }] }, new Map());
  assert.equal(blocked.body.choices[0].finish_reason, 'content_filter');
  const recite = fromGeminiResponse({ candidates: [{ finishReason: 'RECITATION', content: { parts: [{ text: 'x' }] } }] }, new Map());
  assert.equal(recite.body.choices[0].finish_reason, 'content_filter');
  const maxed = fromGeminiResponse({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'x' }] } }] }, new Map());
  assert.equal(maxed.body.choices[0].finish_reason, 'length');
  const maxedTools = fromGeminiResponse({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ functionCall: { name: 'f', args: {} } }] } }] }, new Map());
  assert.equal(maxedTools.body.choices[0].finish_reason, 'tool_calls');
});

test('fromGeminiResponse: thought parts give neither text nor tool calls nor stored signatures; plain text parts concatenate', () => {
  const sigs = new Map();
  const r = fromGeminiResponse({ candidates: [{ finishReason: 'STOP', content: { parts: [
    { thought: true, text: 'secret thinking' },
    { thought: true, functionCall: { name: 'f', args: {} }, thoughtSignature: 'TS' },
    { text: 'a' }, { text: 'b' },
  ] } }] }, sigs);
  const msg = r.body.choices[0].message;
  assert.equal(msg.content, 'ab');
  assert.ok(!('tool_calls' in msg));
  assert.equal(sigs.size, 0, 'a signature riding on a thought part is not kept');
  assert.equal(r.body.choices[0].finish_reason, 'stop');
});

test('fromGeminiResponse: thoughts tokens count into output tokens even when candidate tokens are absent; empty parts give null content', () => {
  const r = fromGeminiResponse({ candidates: [{ finishReason: 'STOP', content: { parts: [] } }], usageMetadata: { promptTokenCount: 10, thoughtsTokenCount: 4 } }, new Map());
  assert.deepEqual(r.usage, { promptTokens: 10, cachedTokens: 0, outputTokens: 4, thoughtTokens: 4 });
  assert.equal(r.body.choices[0].message.content, null);
});
