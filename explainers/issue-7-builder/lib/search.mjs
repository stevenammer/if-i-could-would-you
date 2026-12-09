// Bounded search for what's already out there (CONTRACT v4 section 4). The record shape and the "nothing checked"
// default come from See it. Spec it. Send it. research/connectors.js researchRecord (Apache-2.0): a source that isn't
// connected says so plainly instead of pretending it looked. Results are third-party text: data, never instructions.
import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { ProviderError } from './providers/errors.mjs';
import { httpsUrl } from './spec.mjs';

export const SEARCH_LABEL = 'Found by search. Nobody has checked it.';
export const NOT_CONNECTED = Object.freeze({ status: 'not connected', finding: 'nothing checked', checkedAt: null });
const RESULT_KEYS = new Set(['title', 'url', 'snippet', 'source', 'license']);

// One result is { title (<= 120), url (https only, <= 300), snippet (<= 300), source: 'github'|'fake', license? (<= 40) }.
// Anything else is dropped, never repaired.
export function cleanResult(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  if (Object.keys(r).some((k) => !RESULT_KEYS.has(k))) return null;
  if (typeof r.title !== 'string' || !r.title.trim() || r.title.length > 120) return null;
  if (!httpsUrl(r.url)) return null;
  if (typeof r.snippet !== 'string' || r.snippet.length > 300) return null;
  if (r.source !== 'github' && r.source !== 'fake') return null;
  if (r.license !== undefined && (typeof r.license !== 'string' || r.license.length > 40)) return null;
  const out = { title: r.title, url: r.url, snippet: r.snippet, source: r.source };
  if (r.license !== undefined) out.license = r.license;
  return out;
}
export const cleanResults = (list, max = 5) => (Array.isArray(list) ? list.map(cleanResult).filter(Boolean).slice(0, max) : []);

// The researchRecord shape for one query.
export function searchRecord({ status, count = 0, at = null }) {
  if (status === 'checked') return { status, finding: count ? `${count} found` : 'nothing found', checkedAt: at };
  if (status === 'failed') return { status, finding: 'source failed; no result verified', checkedAt: at };
  return { ...NOT_CONNECTED };
}

// SEARCH=fake|github. Unset means fake when PROVIDER=fake; anything else (unset with a real provider, empty, unknown)
// means no provider: the record is "not connected" and nothing is charged.
export function searchProviderName(env = {}) {
  const raw = env.SEARCH;
  const name = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (name === 'fake' || name === 'github') return name;
  if (raw === undefined && String(env.PROVIDER || '').toLowerCase() === 'fake') return 'fake';
  return null;
}

export function createSearchProvider(env = {}, { now = () => new Date(), fetchImpl = globalThis.fetch } = {}) {
  const name = searchProviderName(env);
  if (name === 'fake') return fakeSearch({ scriptPath: env.FAKE_SEARCH_SCRIPT, logPath: env.FAKE_CALL_LOG, now });
  if (name === 'github') return githubSearch({ fetchImpl });
  return null;
}

// FAKE_SEARCH_SCRIPT: a JSON array of { kind: 'ok'|'status'|'sleep', results?, status?, ms? }, one entry per search,
// default ok with zero results. Every search appends { call: 'search', kind, provider: 'fake', at } to FAKE_CALL_LOG.
export function fakeSearch({ scriptPath, logPath, now = () => new Date() } = {}) {
  let lastText = null;
  let cursor = 0;
  function nextEntry() {
    if (!scriptPath) return { kind: 'ok' };
    let text = '[]';
    let stamp = '';
    try { stamp = String(statSync(scriptPath, { bigint: true }).mtimeNs); text = readFileSync(scriptPath, 'utf8'); } catch { text = '[]'; }
    if (`${stamp}|${text}` !== lastText) { lastText = `${stamp}|${text}`; cursor = 0; }
    let list = [];
    try { list = JSON.parse(text); } catch { list = []; }
    if (!Array.isArray(list)) list = [];
    const entry = cursor < list.length ? list[cursor] : { kind: 'ok' };
    cursor += 1;
    return entry && typeof entry === 'object' ? entry : { kind: 'ok' };
  }
  return {
    name: 'fake',
    async call(request) {
      const entry = nextEntry();
      const kind = ['ok', 'status', 'sleep'].includes(entry.kind) ? entry.kind : 'ok';
      if (logPath) appendFileSync(logPath, `${JSON.stringify({ call: 'search', kind, provider: 'fake', at: now().toISOString() })}\n`);
      if (kind === 'status') throw new ProviderError(Number(entry.status) || 500, String(entry.message || `fake search status ${entry.status}`));
      if (kind === 'sleep') {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, Math.max(0, Number(entry.ms) || 0));
          request.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new ProviderError(0, 'timeout')); }, { once: true });
        });
      }
      return { kind: 'ok', results: Array.isArray(entry.results) ? entry.results : [] };
    },
  };
}

// GitHub's public repository search (no key). The query goes only as a query string.
export function githubSearch({ fetchImpl = globalThis.fetch } = {}) {
  return {
    name: 'github',
    async call(request) {
      const url = `https://api.github.com/search/repositories?per_page=5&q=${encodeURIComponent(String(request.query || ''))}`;
      let response;
      try {
        response = await fetchImpl(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'issue-7-builder' }, signal: request.signal, redirect: 'error' });
      } catch {
        throw new ProviderError(0, 'search did not answer');
      }
      if (!response.ok) throw new ProviderError(response.status, `github search ${response.status}`);
      let body;
      try { body = JSON.parse((await response.text()).slice(0, 512 * 1024)); } catch { throw new ProviderError(502, 'github search sent something unreadable'); }
      const items = Array.isArray(body?.items) ? body.items.slice(0, 5) : [];
      return {
        kind: 'ok',
        results: items.map((it) => {
          const r = { title: String(it?.full_name || '').slice(0, 120), url: String(it?.html_url || ''), snippet: String(it?.description || '').slice(0, 300), source: 'github' };
          const spdx = it?.license?.spdx_id;
          if (typeof spdx === 'string' && spdx && spdx !== 'NOASSERTION') r.license = spdx.slice(0, 40);
          return r;
        }),
      };
    },
  };
}
