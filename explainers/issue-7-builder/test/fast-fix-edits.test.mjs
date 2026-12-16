// Fast fix via exact edits, repo-level (fake provider, no spend).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, waitStatus, SPEC, HTML_OK, advance } from './helpers.mjs';
import { applyFixEdits } from '../lib/prompts.mjs';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

async function builtProject() {
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  await client.put(`/api/projects/${data.id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, data.id, 'spec');
  await client.put(`/api/projects/${data.id}/spec`, { spec: SPEC });
  await advance(client, data.id, 'spend');
  s.setScript([{ html: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  const a = await client.post(`/api/projects/${data.id}/approve`, { tier: 'fast', operation: 'build' });
  await client.post(`/api/projects/${data.id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  assert.equal((await waitStatus(client, data.id)).data.status, 'done');
  return { client, id: data.id };
}
async function fix(client, id, extra = {}) {
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'fix' });
  const r = await client.post(`/api/projects/${id}/fix`, { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, tapped: 'the box', expected: 'a reveal', got: 'nothing', ...extra });
  assert.equal(r.status, 202, JSON.stringify(r.data));
  return (await waitStatus(client, id)).data;
}
const edits = (find, replace) => JSON.stringify({ edits: [{ find, replace }] });

// The residual check only offers small edits when the problem is checkable (a ReferenceError
// naming a missing identifier, or validator violations). A reader report alone goes whole-page.
test('a reader report alone is not checkable, so edits are refused and the whole page regenerates', async () => {
  const { client, id } = await builtProject();
  s.setScript([{ html: edits('Happy birthday, Maya!</p>', 'Happy birthday, Maya! Look inside.</p>') }, { html: HTML_OK(['b1', 'b2']) }, { json: { verdict: 'allowed' } }]);
  const st = await fix(client, id);
  assert.equal(st.status, 'done', JSON.stringify(st));
  assert.equal(s.calls().filter((c) => c.call === 'fix').length, 2, 'edits attempt refused, then whole-page fallback');
});

test('a clean edits answer to a checkable problem commits the edited page, one fix call', async () => {
  const { client, id } = await builtProject();
  s.setScript([{ html: edits('Happy birthday, Maya!</p>', 'Happy birthday, Maya! Look inside.</p>') }, { json: { verdict: 'allowed' } }]);
  const st = await fix(client, id, { error: 'ReferenceError: prizeText is not defined' });
  assert.equal(st.status, 'done', JSON.stringify(st));
  const v = await client.get(`/api/projects/${id}/versions/2`);
  assert.equal(v.status, 200);
  const raw = await (await fetch(v.data.rawUrl)).text();
  assert.match(raw, /Look inside/);
  assert.match(raw, /data-check="b2"/, 'the rest of the page is untouched');
  assert.equal(s.calls().filter((c) => c.call === 'fix').length, 1);
});

test('a non-unique find is refused and the whole-page regeneration runs', async () => {
  const { client, id } = await builtProject();
  s.setScript([{ html: edits('<button data-check', '<button class="x" data-check') }, { html: HTML_OK(['b1', 'b2']) }, { json: { verdict: 'allowed' } }]);
  const st = await fix(client, id);
  assert.equal(st.status, 'done', JSON.stringify(st));
  assert.equal(s.calls().filter((c) => c.call === 'fix').length, 2, 'edits attempt then whole-page fallback');
});

test('applier: all or nothing, strict rules', () => {
  const page = '<p>aaaaaaaaaaaaaaaaaaaa one</p><p>aaaaaaaaaaaaaaaaaaaa two</p>';
  assert.equal(applyFixEdits(page, edits('aaaaaaaaaaaaaaaaaaaa', 'b')).reason, 'find_not_unique');
  assert.equal(applyFixEdits(page, edits('<p>aaaaaaaaaaaaaaaaaaaa one</p>', '<p>aaaaaaaaaaaaaaaaaaaa one</p>')).reason, 'no_change');
  assert.equal(applyFixEdits(page, edits('short', 'x')).reason, 'edit_size');
  assert.equal(applyFixEdits(page, '<html>whole page</html>').reason, 'not_json');
  assert.equal(applyFixEdits(page, JSON.stringify({ edits: [], extra: 1 })).reason, 'edit_shape');
  const ok = applyFixEdits(page, edits('<p>aaaaaaaaaaaaaaaaaaaa one</p>', '<p>fixed</p>'));
  assert.equal(ok.ok, true);
  assert.equal(ok.html, '<p>fixed</p><p>aaaaaaaaaaaaaaaaaaaa two</p>');
});

test('review fix: an edit that adds the redaction placeholder is refused, one already in the text is allowed', () => {
  const H = '[private detail hidden]';
  const page = `<p>aaaaaaaaaaaaaaaaaaaa one</p><p>keep ${H} stays aaaaaaaaaaaa</p>`;
  assert.equal(applyFixEdits(page, edits('<p>aaaaaaaaaaaaaaaaaaaa one</p>', `<p>call ${H}</p>`)).reason, 'redacted_text');
  assert.equal(applyFixEdits(page, edits(`<p>keep ${H} stays aaaaaaaaaaaa</p>`, `<p>kept ${H} stays aaaaaaaaaaaa</p>`)).ok, true);
});
