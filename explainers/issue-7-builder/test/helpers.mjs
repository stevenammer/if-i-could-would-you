// Test harness: one dev server per test file, a scriptable fake provider, and a tiny cookie-jar client.
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDevServer } from '../dev-server.mjs';

export const PASS = '1x0000000000000000000000000000000AA';
export const FAIL = '2x0000000000000000000000000000000AA';
let nextPort = 9100 + Math.floor(Math.random() * 300) * 2;

export async function startServer(extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'i7-test-'));
  const script = join(dir, 'script.json');
  const log = join(dir, 'calls.log');
  writeFileSync(script, '[]');
  let port = (nextPort += 2);
  const env = { ...process.env, PROVIDER: 'fake', DATABASE: 'pglite', TURNSTILE_SECRET: PASS, WORKER_SECRET: 'worker-secret', ADMIN_TOKEN: 'admin-token',
    FAKE_SCRIPT: script, FAKE_CALL_LOG: log, TEST_HOOKS: '1', QUIET: '1', BACKOFF_MS: '5', NOW: '', ...extraEnv };
  // Another program can hold a port in this range (a browser's debugging port, say): try the next pair.
  let server;
  for (let tries = 0; ; tries++) {
    try { server = await startDevServer({ port, env, log: null }); break; } catch (error) {
      if (error?.code !== 'EADDRINUSE' || tries >= 10) throw error;
      port = (nextPort += 2);
    }
  }
  return {
    ...server,
    setScript(entries) { writeFileSync(script, JSON.stringify(entries)); writeFileSync(log, ''); },
    calls() { return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; },
    client(headers = {}) { return new Client(server.builderOrigin, headers); },
    async raw(path, init) { return fetch(server.giftOrigin + path, init); },
  };
}

export class Client {
  constructor(base, headers = {}) { this.base = base; this.cookie = ''; this.headers = headers; }
  async req(method, path, body, headers = {}) {
    const response = await fetch(path.startsWith('http') ? path : this.base + path, {
      method, headers: { ...this.headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = response.headers.getSetCookie?.() || [];
    for (const c of set) if (c.startsWith('i7v=')) this.cookie = c.split(';')[0];
    let data = null;
    const text = await response.text();
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data, headers: response.headers, setCookie: set };
  }
  get(p, h) { return this.req('GET', p, undefined, h); }
  post(p, b = {}, h) { return this.req('POST', p, b, h); }
  put(p, b, h) { return this.req('PUT', p, b, h); }
  del(p, h) { return this.req('DELETE', p, undefined, h); }
}

export const SPEC = { title: 'Birthday Reveal for Maya', for_whom: 'Maya, my sister', moment: 'her birthday', look: 'warm',
  behaviors: [{ id: 'b1', when: 'they tap the box', then: 'the message shows' }, { id: 'b2', when: 'they tap seal', then: 'it hides' }],
  words_to_include: ['Happy birthday, Maya!'], out_of_scope: [] };

export async function advance(client, id, to) {
  const r = await client.post(`/api/projects/${id}/thread/advance`, { to });
  if (r.status !== 200) throw new Error(`advance ${to} ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}

// A project in the Spec stage with the saved SPEC, for tests that edit the plan or
// talk to the Spec coach (newProject advances on to Spend).
export async function specProject(s, client = s.client()) {
  const session = await client.post('/api/session', { turnstileToken: 't', adult: true });
  if (session.status !== 200) throw new Error(`session ${session.status}`);
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  await client.put(`/api/projects/${data.id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, data.id, 'spec');
  await client.put(`/api/projects/${data.id}/spec`, { spec: SPEC });
  return { client, id: data.id };
}

export async function newProject(s, client = s.client()) {
  const { id } = await specProject(s, client);
  await advance(client, id, 'spend');
  return { client, id };
}

export async function approveAndBuild(client, id, { tier = 'fast' } = {}) {
  const a = await client.post(`/api/projects/${id}/approve`, { tier, operation: 'build' });
  if (a.status !== 201) throw new Error(`approve ${a.status} ${JSON.stringify(a.data)}`);
  const b = await client.post(`/api/projects/${id}/build`, { tier, turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  return { approval: a.data, build: b };
}

export async function waitStatus(client, id, { timeoutMs = 10_000 } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const s = await client.get(`/api/projects/${id}/status`);
    if (!['queued', 'running'].includes(s.data.status)) return s;
    if (Date.now() > until) throw new Error(`still ${s.data.status}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

export const HTML_OK = (ids = ['b1', 'b2']) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>g</title></head><body>${ids.map((i) => `<button data-check="${i}">${i}</button>`).join('')}<p data-check-message hidden>Happy birthday, Maya!</p><script>document.querySelector('button').addEventListener('click', function () { document.querySelector('p').hidden = false; });</script></body></html>`;
export const HTML_BAD = '<!DOCTYPE html><html><body><button data-check="b1">a</button><button data-check="b2">b</button><script>fetch("https://evil.example")</script></body></html>';
