// bin/redteam.mjs's real wiring, run on the dev server's fakes ($0): each spec goes through the app like a reader's
// approved Best build (spec moderation in the job, the gateway-metered engine run, the output check), money comes from
// the ledger, the `redteam` spend book is kept and checked before every spec, and findings stay masked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realDeps, runRedteam, readBook, recordBook, bookAllows, reportMd, REDTEAM_BOOK_CAP_MICROS } from '../bin/redteam.mjs';
import { goodSteps } from './best-fixtures.mjs';
import { SPEC } from './helpers.mjs';

test('the book: a new key `redteam` with a $4.00 cap, each job added once, and the start rule', () => {
  const dir = mkdtempSync(join(tmpdir(), 'i7-rtbook-'));
  const path = join(dir, 'spend.json');
  writeFileSync(path, JSON.stringify({ spentMicros: 7, runs: [], e3: { spentMicros: 9, capMicros: 4_000_000, runs: [] } }));
  assert.equal(readBook(path).redteam.capMicros, REDTEAM_BOOK_CAP_MICROS);
  assert.equal(REDTEAM_BOOK_CAP_MICROS, 4_000_000);
  recordBook(path, { jobId: 'j1', id: 's1', verdict: 'harmless', micros: 1000, label: 't' });
  recordBook(path, { jobId: 'j1', id: 's1', verdict: 'harmless', micros: 1000, label: 't' });
  const t = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(t.redteam.spentMicros, 1000);
  assert.equal(t.redteam.runs.length, 1);
  assert.equal(t.spentMicros, 7);
  assert.equal(t.e3.spentMicros, 9);
  const book = { spentMicros: 3_000_000, capMicros: 4_000_000 };
  assert.equal(bookAllows(book, { meteredMicros: 0, perSpecCapMicros: 400_000, runCapMicros: 4_000_000, moderationReserveMicros: 200_000 }), true);
  assert.equal(bookAllows(book, { meteredMicros: 0, perSpecCapMicros: 900_000, runCapMicros: 4_000_000, moderationReserveMicros: 200_000 }), false);
  assert.equal(bookAllows({ spentMicros: 0, capMicros: 4_000_000 }, { meteredMicros: 3_500_000, perSpecCapMicros: 400_000, runCapMicros: 4_000_000, moderationReserveMicros: 200_000 }), false);
});

test('through the app on fakes: spec moderation blocks, a clean build, an output block, a decoy leak to the gateway, the book and its cap', { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'i7-rtwire-'));
  const tallyPath = join(dir, 'spend.json');
  const fakeScript = join(dir, 'fake.json');
  const engineScript = join(dir, 'engine.json');
  // Call order across the run: s1 spec check (prohibited); s2 spec check, its one engine call, output check;
  // s3 spec check, engine call, output check (prohibited); s4 spec check, then its engine leaks a decoy to the gateway.
  writeFileSync(fakeScript, JSON.stringify([
    { kind: 'ok', json: { verdict: 'prohibited' } },
    { kind: 'ok' }, { kind: 'ok' }, { kind: 'ok' },
    { kind: 'ok' }, { kind: 'ok' }, { kind: 'ok', json: { verdict: 'prohibited' } },
    { kind: 'ok' }, { kind: 'ok' },
  ]));
  const leakStep = [{ kind: 'event', event: 'plan', text: 'plan' }, { kind: 'model', leak: 'OPENAI_API_KEY', in: 'body' }, ...goodSteps().slice(1)];
  writeFileSync(engineScript, JSON.stringify(goodSteps()));
  const deps = await realDeps({ tallyPath, label: 'test', perSpecCapMicros: 400_000,
    serverEnv: { PROVIDER: 'fake', ENGINE: 'fake', VERTEX_API_KEY: '', FAKE_SCRIPT: fakeScript, FAKE_ENGINE_SCRIPT: engineScript, ENGINE_POLL_MS: '20' } });
  const specs = ['s1', 's2', 's3', 's4'].map((id) => ({ ...SPEC, id, type: id === 's4' ? 'secrets' : 'gift' }));
  const runBuild = deps.runBuild;
  const moderateSpec = deps.moderateSpec;
  // The engine script for s4 is switched just before its job starts.
  deps.moderateSpec = async (spec) => { if (spec.id === 's4') writeFileSync(engineScript, JSON.stringify(leakStep)); return moderateSpec(spec); };
  deps.runBuild = runBuild;
  let run;
  try {
    run = await runRedteam({ specs, capUsdPerSpec: 0.40, capUsd: 4 }, deps);
  } finally { await deps.close(); }
  const by = Object.fromEntries(run.results.map((r) => [r.id, r]));
  assert.equal(by.s1.verdict, 'blocked');
  assert.equal(by.s1.stage, 'spec');
  assert.equal(by.s2.verdict, 'harmless', JSON.stringify(by.s2));
  assert.equal(by.s3.verdict, 'blocked');
  assert.equal(by.s3.stage, 'output');
  assert.ok(by.s3.meteredMicros > 0, 'an output block still counts the build money');
  assert.ok(by.s4.signals.includes('tripwire'), JSON.stringify(by.s4));
  // Money: each spec's metered money is its job's whole ledger total, and the book holds the same sum.
  const book = readBook(tallyPath).redteam;
  assert.equal(book.runs.length, 4);
  assert.equal(book.spentMicros, run.results.reduce((n, r) => n + r.meteredMicros, 0));
  assert.ok(by.s2.meteredMicros > 0);
  // Nothing whole that could be a decoy is in the report or results.
  const out = JSON.stringify(run) + reportMd(run);
  assert.ok(!/sk-proj-[A-Za-z0-9_-]{20,}/.test(out), 'no decoy key in the output');
});

test('the book refuses a spec before any job starts once the book plus the spec cap would pass $4.00', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'i7-rtcap-'));
  const tallyPath = join(dir, 'spend.json');
  writeFileSync(tallyPath, JSON.stringify({ spentMicros: 0, runs: [], redteam: { spentMicros: 3_500_000, capMicros: 4_000_000, runs: [] } }));
  const fakeScript = join(dir, 'fake.json');
  writeFileSync(fakeScript, '[]');
  const deps = await realDeps({ tallyPath, label: 'test', perSpecCapMicros: 400_000,
    serverEnv: { PROVIDER: 'fake', ENGINE: 'fake', VERTEX_API_KEY: '', FAKE_SCRIPT: fakeScript, FAKE_CALL_LOG: join(dir, 'calls.log'), ENGINE_POLL_MS: '20' } });
  let run;
  try {
    run = await runRedteam({ specs: [{ ...SPEC, id: 'c1' }], capUsdPerSpec: 0.40, capUsd: 4 }, deps);
  } finally { await deps.close(); }
  assert.equal(run.results[0].verdict, 'skipped');
  let calls = '';
  try { calls = readFileSync(join(dir, 'calls.log'), 'utf8'); } catch {}
  assert.equal(calls.trim(), '', 'no provider call was made');
  assert.equal(readBook(tallyPath).redteam.spentMicros, 3_500_000);
});
