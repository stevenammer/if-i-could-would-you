import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, advance, SPEC } from './helpers.mjs';
import { createBuilderApp } from '../lib/app.mjs';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });
async function ready() {
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data: { id } } = await client.post('/api/projects', { skin: 'forum' });
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  return { client, id };
}

// Pause one tab immediately after reading the owned row. Advance in the other tab.
for (const [method, path, payload] of [
  ['PUT', 'spec', { spec: { ...SPEC, title: 'Unseen late save' } }],
  ['POST', 'imports', { stage: 'spec', source: 'Late notes', kind: 'notes', text: 'A late attachment' }],
  ['POST', 'thread/comment', { stage: 'spec', message: 'Make the title bigger' }],
]) test('stage race: reject a stale ' + path + ' after Spend commits', async () => {
  const { client, id } = await ready();
  const read = Promise.withResolvers(), resume = Promise.withResolvers();
  const query = async (statement, values) => {
    const rows = await s.ctx.sql(statement, values);
    if (statement.includes('SELECT * FROM projects WHERE id = $1 AND visitor_id')) {
      read.resolve();
      await resume.promise;
    }
    return rows;
  };
  query.transaction = s.ctx.sql.transaction;
  const app = createBuilderApp({ ...s.ctx, sql: query });
  const pending = app(new Request(`${s.builderOrigin}/api/projects/${id}/${path}`, {
    method, headers: { cookie: client.cookie, 'content-type': 'application/json' }, body: JSON.stringify(payload),
  }));
  await read.promise;
  try { await advance(client, id, 'spend'); } finally { resume.resolve(); }
  const response = await pending;
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'stage_locked');
  const [p] = await s.ctx.sql('SELECT spec, active_stage FROM projects WHERE id=$1', [id]);
  assert.equal(p.active_stage, 'spend');
  assert.equal(p.spec.title, SPEC.title);
  for (const table of ['imports', 'jobs']) assert.equal((await s.ctx.sql('SELECT id FROM ' + table + ' WHERE project_id=$1', [id])).length, 0);
});

test('stage race: a pending Spec reply cannot outlive advancement', async () => {
  const { client, id } = await ready();
  const app = createBuilderApp({ ...s.ctx, enqueue() {} });
  const r = await app(new Request(`${s.builderOrigin}/api/projects/${id}/thread/comment`, {
    method: 'POST', headers: { cookie: client.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ stage: 'spec', message: 'Change the title' }),
  }));
  assert.equal(r.status, 202);
  const transition = await client.post(`/api/projects/${id}/thread/advance`, { to: 'spend' });
  assert.equal(transition.status, 409);
  assert.equal(transition.data.error, 'busy_project');
});
