// Two plan rules over HTTP: a 429 that only mentions quota is busy (never rest), and a double-tapped spec turn makes
// one model call, guarded by the jobs table's unique idempotency key rather than anything in memory.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, newProject, specProject, approveAndBuild, waitStatus } from './helpers.mjs';

const VERTEX_429 = 'Resource has been exhausted (e.g. check quota). Please try again later.';
let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

test("Vertex's ordinary 429 then ok: the build finishes, nothing rests, the home page isn't resting", async () => {
  const { client, id } = await newProject(s);
  s.setScript([{ kind: 'status', status: 429, message: VERTEX_429 }]);
  await approveAndBuild(client, id);
  const st = await waitStatus(client, id);
  assert.equal(st.data.status, 'done');
  assert.doesNotMatch(JSON.stringify(st.data), /rest/i);
  const project = (await client.get(`/api/projects/${id}`)).data;
  assert.doesNotMatch(JSON.stringify(project.job), /rest/i);
  assert.deepEqual(s.calls().filter((c) => c.call === 'build').map((c) => c.kind), ['status', 'ok']);
  const config = (await client.get('/api/config')).data;
  assert.equal(config.resting, false);
  assert.equal(config.restReason, null);
  assert.equal(await s.ctx.restReason(), null);
  const home = await (await fetch(`${s.builderOrigin}/`)).text();
  assert.doesNotMatch(home, /builder is resting/i);
});

test('a 429 that names a billing account spend cap still rests', async () => {
  const t = await startServer();
  try {
    const { client, id } = await newProject(t);
    t.setScript([{ kind: 'status', status: 429, message: 'Billing account spend cap exceeded' }]);
    await approveAndBuild(client, id);
    assert.equal((await waitStatus(client, id)).data.status, 'resting');
    assert.equal((await client.get('/api/config')).data.resting, true);
  } finally { await t.close(); }
});

async function doubleTap(client, id, body) {
  return Promise.all([client.post(`/api/projects/${id}/spec-turn`, body), client.post(`/api/projects/${id}/spec-turn`, body)]);
}

for (const [label, body] of [['with the turn number', { message: 'hello', turn: 1 }], ['without a turn number', { message: 'hello' }]]) {
  test(`double-tapped spec turn ${label}: one job, one model call, every time`, async () => {
    for (let k = 0; k < 8; k++) {
      const { client, id } = await specProject(s);
      s.setScript([]);
      const [a, b] = await doubleTap(client, id, body);
      assert.equal(a.status, 202); assert.equal(b.status, 202);
      assert.equal(a.data.jobId, b.data.jobId, `round ${k}`);
      await waitStatus(client, id);
      assert.equal(s.calls().filter((c) => c.call === 'spec_turn').length, 1, `round ${k}`);
      assert.equal((await client.get(`/api/projects/${id}`)).data.coachTurns, 1);
    }
  });
}

test('a duplicate that lands after the turn finished is the same turn; the same words later are a new turn', async () => {
  const { client, id } = await specProject(s);
  s.setScript([]);
  const first = await client.post(`/api/projects/${id}/spec-turn`, { message: 'yes' });
  await waitStatus(client, id);
  const late = await client.post(`/api/projects/${id}/spec-turn`, { message: 'yes' });
  assert.equal(late.data.jobId, first.data.jobId);
  assert.equal(s.calls().filter((c) => c.call === 'spec_turn').length, 1);
  const clock = await client.post('/__test/clock', { now: new Date(Date.now() + 60_000).toISOString() });
  assert.ok(clock.status < 300);
  const again = await client.post(`/api/projects/${id}/spec-turn`, { message: 'yes' });
  assert.notEqual(again.data.jobId, first.data.jobId);
  await waitStatus(client, id);
  assert.equal(s.calls().filter((c) => c.call === 'spec_turn').length, 2);
  assert.equal((await client.get(`/api/projects/${id}`)).data.coachTurns, 2);
});

test('a double-tap of the 7th turn is refused by the cap and makes no call', async () => {
  const { client, id } = await specProject(s);
  s.setScript([]);
  for (let i = 1; i <= 6; i++) {
    const [a, b] = await doubleTap(client, id, { message: `turn ${i}`, turn: i });
    assert.equal(a.data.jobId, b.data.jobId);
    await waitStatus(client, id);
  }
  const [a, b] = await doubleTap(client, id, { message: 'one more', turn: 7 });
  for (const r of [a, b]) { assert.ok(r.status >= 400 && r.status < 500); assert.deepEqual(r.data.options, ['review', 'simplify', 'stop']); }
  assert.equal(s.calls().filter((c) => c.call === 'spec_turn').length, 6);
});
