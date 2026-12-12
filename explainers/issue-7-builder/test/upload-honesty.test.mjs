// Upload diagnosability + backend honesty regressions (Dec 11 repair, Track A1).
// The reader test failed with every upload answering "We can't read .<ext> files yet" while the real worker
// error was discarded unlogged. These tests pin the honest classes: unsupported only for formats with no
// reader, parse for damaged/mislabeled files we do read, worker_error (with the real error logged
// server-side, detail stripped from the result) when our side fails. Magic bytes correct a lying or missing
// extension; weak magic never overrides one. Fixtures are synthetic same-shape stand-ins (a ~23 KB plan as
// .txt/.md, a real PDF) so nothing private or binary is checked in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { zipSync, strToU8 } from 'fflate';
import { extractFile, resolveWorkerUrl } from '../lib/extract.mjs';
import { extractCore, isPdf } from '../lib/extract-core.mjs';
import { makePdf, docx } from './helpers/import-fixtures.mjs';

const plan = ('# The plan\nproblem: the garden game needs real painting\n' + 'detail line about poses and colors\n'.repeat(700)).slice(0, 23_025);
const captured = () => { const entries = []; return { entries, log: (e) => entries.push(e) }; };

test('honesty: a ~23 KB plan extracts end to end as .txt and as .md, whole', async () => {
  for (const [name, mime] of [['plan.txt', 'text/plain'], ['plan.md', 'text/markdown'], ['plan.md', ''], ['plan.txt', 'application/octet-stream']]) {
    const r = await extractFile({ name, mime, bytes: strToU8(plan) });
    assert.equal(r.ok, true, `${name} ${mime}: ${JSON.stringify(r)}`);
    assert.ok(r.text.includes('real painting'));
    assert.ok(r.text.length > 22_000, `not silently truncated: ${r.text.length}`);
  }
});

test('honesty: a PDF extracts as .pdf, extensionless, and renamed .txt/.md (magic beats the name)', async () => {
  const pdf = makePdf(['problem: from a PDF']);
  for (const [name, mime] of [['paper.pdf', 'application/pdf'], ['paper', 'application/pdf'], ['paper', ''], ['paper.txt', 'text/plain'], ['paper.md', 'text/markdown']]) {
    const r = await extractFile({ name, mime, bytes: pdf });
    assert.equal(r.ok, true, `${name}: ${JSON.stringify(r)}`);
    assert.ok(r.text.includes('problem: from a PDF'), name);
  }
});

test('honesty: plain text that merely starts with %PDF- still reads as text under a text name', async () => {
  const r = await extractFile({ name: 'notes.txt', mime: 'text/plain', bytes: strToU8('%PDF-1.4 not really a pdf, just words about one') });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.text.startsWith('%PDF-1.4 not really'));
  assert.equal(isPdf(strToU8('%PDF-1.4 words')), true);
  assert.equal(isPdf(strToU8('%PDF-1.4 words'), true), false, 'strong magic also needs the %%EOF trailer');
});

test('honesty: a damaged PDF is a parse failure with the real error logged, never "unsupported"', async () => {
  const { entries, log } = captured();
  const r = await extractFile({ name: 'bad.pdf', mime: 'application/pdf', bytes: strToU8('%PDF-1.4 SECRET-CONTENT-MARKER not really') }, undefined, { log });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'parse');
  assert.equal(r.message, "We couldn't read that PDF. Paste the text or save it as a doc.");
  assert.equal(r.detail, undefined, 'log detail is stripped before the result reaches a caller');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].event, 'extract_failed');
  assert.equal(entries[0].code, 'parse');
  assert.ok(entries[0].errorName, 'the real parser error name is logged');
  assert.ok(entries[0].errorMessage, 'the real parser error message is logged');
  assert.ok(!JSON.stringify(entries).includes('SECRET-CONTENT-MARKER'), 'file content never reaches the log');
  assert.ok(!JSON.stringify(entries).includes('bad.pdf'), 'the filename never reaches the log');
});

test('honesty: extensionless damaged PDF and PDF-MIME garbage say damaged, not unsupported', async () => {
  for (const [name, mime] of [['download', 'application/pdf'], ['download', ''], ['download.bin', 'application/pdf']]) {
    const r = await extractFile({ name, mime, bytes: strToU8('%PDF-1.4 garbage') });
    assert.deepEqual([r.ok, r.code], [false, 'parse'], `${name} ${mime}: ${JSON.stringify(r)}`);
    assert.ok(!/can't read/.test(r.message), r.message);
  }
});

test('honesty: binary bytes under .md/.txt are damaged-or-mislabeled, not "can\'t read .md files yet"', async () => {
  const r = await extractFile({ name: 'plan.md', mime: 'text/markdown', bytes: new Uint8Array([1, 0, 2, 0, 255, 254, 0, 9]) });
  assert.equal(r.code, 'parse');
  assert.match(r.message, /doesn't look like readable text/);
  assert.ok(!/can't read \.md files yet/.test(r.message));
});

test('honesty: zip bytes under a text name are refused as the archive they are', async () => {
  const zip = zipSync({ 'a.txt': strToU8('hello inside') });
  const r = await extractFile({ name: 'evil.txt', mime: 'text/plain', bytes: zip });
  assert.equal(r.code, 'parse');
  assert.match(r.message, /really a zip archive, not a \.txt file/);
});

test('honesty: .docx without zip magic is damaged; extensionless docx by MIME reads', async () => {
  const damaged = await extractFile({ name: 'brief.docx', mime: '', bytes: strToU8('just words, no zip here') });
  assert.equal(damaged.code, 'parse');
  assert.match(damaged.message, /damaged, or it isn't really a \.docx/);
  const ok = await extractFile({ name: 'brief', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: docx(['problem: from Word']) });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.ok(ok.text.includes('problem: from Word'));
  const badZip = await extractFile({ name: 'export.zip', mime: 'application/zip', bytes: strToU8('not a zip at all') });
  assert.equal(badZip.code, 'parse');
  assert.match(badZip.message, /archive is damaged/);
});

test('honesty: a truly unknown format is still unsupported, in those words', async () => {
  const r = await extractFile({ name: 'thing.xyz', mime: '', bytes: new Uint8Array([1, 0, 2]) });
  assert.deepEqual(r, { ok: false, code: 'unsupported', message: "We can't read .xyz files yet. Paste the text or save it as PDF or a doc." });
});

test('honesty: a worker that throws is worker_error with the real error logged, never masked', async () => {
  const root = mkdtempSync(join(tmpdir(), 'i7-worker-'));
  try {
    const boom = join(root, 'boom.mjs');
    writeFileSync(boom, "const e = new Error('kaboom-marker'); e.code = 'E_KABOOM'; throw e;\n");
    const { entries, log } = captured();
    const r = await extractFile({ name: 'plan.txt', mime: 'text/plain', bytes: strToU8('hello') }, undefined, { log, workerUrl: pathToFileURL(boom) });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'worker_error');
    assert.match(r.message, /couldn't read that file here\. Try again/);
    assert.ok(!/can't read \.txt files yet/.test(r.message));
    assert.equal(entries.length, 1);
    assert.equal(entries[0].errorCode, 'E_KABOOM');
    assert.match(entries[0].errorMessage, /kaboom-marker/);
    assert.equal(entries[0].ext, 'txt');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('honesty: a worker that exits silently and a missing worker file are worker_error, logged', async () => {
  const root = mkdtempSync(join(tmpdir(), 'i7-worker-'));
  try {
    const exit = join(root, 'exit.mjs');
    writeFileSync(exit, 'process.exit(3);\n');
    const a = captured();
    const r1 = await extractFile({ name: 'plan.md', bytes: strToU8('hello') }, undefined, { log: a.log, workerUrl: pathToFileURL(exit) });
    assert.deepEqual([r1.ok, r1.code], [false, 'worker_error']);
    assert.equal(a.entries[0].event, 'worker_exit');
    assert.equal(a.entries[0].exitCode, 3);
    const b = captured();
    const r2 = await extractFile({ name: 'plan.md', bytes: strToU8('hello') }, undefined, { log: b.log, workerUrl: pathToFileURL(join(root, 'nope.mjs')) });
    assert.deepEqual([r2.ok, r2.code], [false, 'worker_error']);
    assert.ok(b.entries.length >= 1 && b.entries[0].errorMessage, 'the spawn failure names its cause in the log');
    const c = captured();
    const r3 = await extractFile({ name: 'plan.md', bytes: strToU8('hello') }, undefined, { log: c.log, workerUrl: null });
    assert.deepEqual([r3.ok, r3.code], [false, 'worker_error']);
    assert.equal(c.entries[0].event, 'worker_not_found');
    assert.ok(c.entries[0].candidates.length > 0, 'the tried candidate paths are logged');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('honesty: worker resolution finds the worker in every deployed bundle shape', () => {
  const root = mkdtempSync(join(tmpdir(), 'i7-bundle-'));
  try {
    const shapes = [
      // Netlify: bundle in netlify/functions/, worker shipped at lib/ (included_files).
      ['netlify/functions/api.mjs', 'lib/extract-worker.mjs'],
      // Task root: bundle at the root, worker at lib/.
      ['api.mjs', 'lib/extract-worker.mjs'],
      // Source tree: sibling in lib/.
      ['lib/extract.mjs', 'lib/extract-worker.mjs'],
      // Checkout-shaped task root.
      ['api.mjs', 'explainers/issue-7-builder/lib/extract-worker.mjs'],
    ];
    shapes.forEach(([from, worker], i) => {
      const base = join(root, `shape${i}`);
      mkdirSync(join(base, worker, '..'), { recursive: true });
      writeFileSync(join(base, worker), '// worker\n');
      const found = resolveWorkerUrl(pathToFileURL(join(base, from)), { cwd: join(root, 'nowhere'), taskRoot: '' });
      assert.equal(found?.pathname, join(base, worker), `shape ${i}: ${from} -> ${worker}`);
    });
    // Working-directory fallback when the module URL gives nothing.
    const base = join(root, 'cwdshape');
    mkdirSync(join(base, 'lib'), { recursive: true });
    writeFileSync(join(base, 'lib/extract-worker.mjs'), '// worker\n');
    const found = resolveWorkerUrl(pathToFileURL(join(root, 'elsewhere/api.mjs')), { cwd: base, taskRoot: '' });
    assert.equal(found?.pathname, join(base, 'lib/extract-worker.mjs'));
    // Nothing anywhere: null, so the caller logs candidates instead of masking.
    assert.equal(resolveWorkerUrl(pathToFileURL(join(root, 'elsewhere/api.mjs')), { cwd: join(root, 'nowhere'), taskRoot: '' }), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('honesty: extractCore dispatch classes at the unit level', async () => {
  await assert.rejects(extractCore({ name: 'a.docx', bytes: strToU8('words') }), (e) => e.code === 'parse');
  await assert.rejects(extractCore({ name: 'a.md', bytes: new Uint8Array([0, 1, 0]) }), (e) => e.code === 'parse' && /readable text/.test(e.message));
  const ok = await extractCore({ name: 'download', mime: 'application/pdf', bytes: makePdf(['problem: mime pdf']) });
  assert.ok(ok.text.includes('problem: mime pdf'));
});

// ---------------------------------------------------------- Spec coach prompt honesty
import { COACH_SYSTEM, coachRequest } from '../lib/prompts.mjs';

test('honesty: the Spec coach prompt no longer mandates takes when confirmed context exists', () => {
  assert.ok(!/^- Then offer 2 or 3 distinct takes/m.test(COACH_SYSTEM), 'no unconditional takes step');
  assert.match(COACH_SYSTEM, /Takes are optional, never a required step/);
  assert.match(COACH_SYSTEM, /do not invent variant takes/);
  assert.match(COACH_SYSTEM, /only when no settled context exists/);
  const assessment = { maturity: 'settled', settled: [{ key: 'gift', answer: 'a hide-and-seek garden game with real painting' }], open: [], assumptions: [], conflicts: [] };
  const withContext = coachRequest({ see: { answers: [] }, assessment, spec: null, coach: [], coach_turns: 0 }, 'build what I brought');
  assert.ok(withContext.user.includes('hide-and-seek garden'), 'confirmed context reaches the coach');
  assert.match(withContext.system, /do not invent variant takes/);
  const bare = coachRequest({ see: { answers: ['a card'] }, assessment: null, spec: null, coach: [], coach_turns: 0 }, 'something nice');
  assert.match(bare.system, /Offer 2 or 3 distinct takes/, 'takes stay available when nothing is settled');
});

// ---------------------------------------------------------- approve expected-hash honesty
import { startServer, newProject, SPEC } from './helpers.mjs';

test('honesty: approve refuses a stale expected hash/revision with 409, accepts the reviewed plan', async () => {
  const s = await startServer();
  try {
    const { client, id } = await newProject(s);
    const view = (await client.get(`/api/projects/${id}`)).data;
    assert.ok(view.specHash, 'project view already exposes the spec hash to review against');
    // The race: reader reviewed this hash, then the plan changed before approve. The
    // spec locks in Spend, so the change lands from another writer.
    assert.equal((await client.put(`/api/projects/${id}/spec`, { spec: { ...SPEC, title: 'Changed after review' } })).status, 409);
    await s.ctx.sql('UPDATE projects SET spec = $2::jsonb, spec_rev = spec_rev + 1 WHERE id = $1',
      [id, JSON.stringify({ ...SPEC, title: 'Changed after review' })]);
    const stale = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build', expectedSpecHash: view.specHash });
    assert.equal(stale.status, 409, JSON.stringify(stale.data));
    assert.equal(stale.data.error, 'spec_changed');
    assert.match(stale.data.message, /changed since you reviewed it/);
    assert.ok(stale.data.specHash && stale.data.specHash !== view.specHash, 'current hash rides along for re-review');
    assert.ok(Number.isInteger(stale.data.specRev));
    const staleRev = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build', expectedSpecRev: stale.data.specRev - 1 });
    assert.equal(staleRev.status, 409);
    const malformed = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build', expectedSpecHash: 42 });
    assert.equal(malformed.status, 400);
    // Matching hash + revision approves, and the response names the revision it bound.
    const ok = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build', expectedSpecHash: stale.data.specHash, expectedSpecRev: stale.data.specRev });
    assert.equal(ok.status, 201, JSON.stringify(ok.data));
    assert.equal(ok.data.specHash, stale.data.specHash);
    assert.equal(ok.data.specRev, stale.data.specRev);
    // Absent fields: back-compat, approves as before. specHash alias (build-call spelling) also works.
    assert.equal((await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' })).status, 201);
    assert.equal((await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build', specHash: stale.data.specHash })).status, 201);
    assert.equal((await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build', specHash: view.specHash })).status, 409);
  } finally { await s.close(); }
});
