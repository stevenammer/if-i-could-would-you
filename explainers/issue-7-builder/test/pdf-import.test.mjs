// PDF import regression (Dec 9): on the bundled Netlify function every file import answered "We can't read .pdf
// files yet" because lib/extract.mjs looked for its worker as a sibling of import.meta.url, and in the bundle that
// code lives in netlify/functions/ while the worker ships as a file at lib/extract-worker.mjs. These tests pin the
// fix: a valid PDF extracts through extractFile and through the route, the extracted text reaches the coach (the
// import assessment), the bundled shape extracts too, and a damaged PDF refuses with the truthful sentence.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { strToU8 } from 'fflate';
import { build } from 'esbuild';
import { startServer, waitStatus } from './helpers.mjs';
import { extractFile } from '../lib/extract.mjs';
import { makePdf, docx } from './helpers/import-fixtures.mjs';

let s;
before(async () => { s = await startServer({ SEARCH: 'fake' }); });
after(async () => { await s.close(); });

async function fresh() {
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  return { client, id: data.id };
}
async function upload(client, id, name, bytes) {
  const form = new FormData();
  form.append('file', new Blob([bytes]), name);
  const r = await fetch(`${s.builderOrigin || s.base || s.origin}/api/projects/${id}/imports/file`, { method: 'POST', headers: client.cookie ? { cookie: client.cookie } : {}, body: form });
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data };
}

// A PDF the way real tools write one: the content stream is FlateDecode-compressed.
function makePdfCompressed(lines) {
  const raw = `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${l.replace(/[()\\]/g, (c) => `\\${c}`)}) Tj T*`).join(' ')} ET`;
  const comp = deflateSync(Buffer.from(raw, 'latin1'));
  const objs = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'),
    Buffer.concat([Buffer.from(`<< /Length ${comp.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'), comp, Buffer.from('\nendstream', 'latin1')]),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
  ];
  let out = Buffer.from('%PDF-1.5\n', 'latin1');
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out = Buffer.concat([out, Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), o, Buffer.from('\nendobj\n', 'latin1')]); });
  const xref = out.length;
  const tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.concat([out, Buffer.from(tail, 'latin1')]);
}

test('pdf: a valid PDF extracts its text through extractFile, plain and compressed', async () => {
  const plain = await extractFile({ name: 'paper.pdf', mime: 'application/pdf', bytes: makePdf(['problem: from a PDF']) });
  assert.equal(plain.ok, true, JSON.stringify(plain));
  assert.equal(plain.type, 'text');
  assert.ok(plain.text.includes('problem: from a PDF'));
  const zipped = await extractFile({ name: 'paper.pdf', mime: 'application/pdf', bytes: makePdfCompressed(['problem: from a compressed PDF']) });
  assert.equal(zipped.ok, true, JSON.stringify(zipped));
  assert.ok(zipped.text.includes('problem: from a compressed PDF'));
});

test('pdf: the route stores a valid PDF as an import; docx, txt and md still read as before', async () => {
  const { client, id } = await fresh();
  const pdf = await upload(client, id, 'paper.pdf', makePdfCompressed(['problem: route level PDF text']));
  assert.equal(pdf.status, 201, JSON.stringify(pdf.data));
  assert.equal(pdf.data.fileName, 'paper.pdf');
  const cases = [
    ['brief.docx', docx(['problem: from Word']), 'problem: from Word'],
    ['notes.txt', strToU8('problem: plain text'), 'problem: plain text'],
    ['plan.md', strToU8('# Plan\nproblem: markdown'), 'problem: markdown'],
  ];
  for (const [name, bytes] of cases) {
    const r = await upload(client, id, name, bytes);
    assert.equal(r.status, 201, `${name}: ${JSON.stringify(r.data)}`);
  }
  const texts = (await s.ctx.sql('SELECT file_name, text FROM imports WHERE project_id = $1 ORDER BY n', [id]));
  assert.ok(texts[0].text.includes('problem: route level PDF text'), texts[0].text);
  for (const [i, [, , expect]] of cases.entries()) assert.ok(texts[i + 1].text.includes(expect), `${texts[i + 1].file_name}: ${texts[i + 1].text}`);
  // An image is still routed to the vision path, not the text path.
  const img = await extractFile({ name: 'photo.png', mime: 'image/png', bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0]) });
  assert.deepEqual([img.ok, img.type, img.mime], [true, 'image', 'image/png']);
});

test('pdf: a damaged PDF refuses plainly and never tells the reader to save it as PDF', async () => {
  const { client, id } = await fresh();
  const r = await upload(client, id, 'bad.pdf', strToU8('%PDF-1.4 not really'));
  assert.equal(r.status, 400);
  assert.equal(r.data.message, "We couldn't read that PDF. Paste the text or save it as a doc.");
  assert.ok(!/can't read \.pdf files yet/.test(r.data.message));
  assert.ok(!/save it as PDF/.test(r.data.message));
});

test('pdf: the extracted text reaches the coach (the import assessment quotes the PDF)', async () => {
  const { client, id } = await fresh();
  const up = await upload(client, id, 'ferry.pdf', makePdf(['problem: the ferry timetable melts every August', 'occurrence: last Tuesday the ferry was late']));
  assert.equal(up.status, 201, JSON.stringify(up.data));
  s.setScript([]);
  const r = await client.post(`/api/projects/${id}/imports/assess`, {});
  assert.equal(r.status, 202);
  const st = (await waitStatus(client, id, { timeoutMs: 15_000 })).data;
  assert.equal(st.status, 'done');
  assert.equal(st.kind, 'import_assess');
  // The fake coach settles a step only by quoting a line from an import it was handed, and validAssessment checks
  // the quote against the stored import word for word: this quote can only exist if the PDF's text reached the call.
  const problem = st.result.settled.find((x) => x.key === 'problem');
  assert.ok(problem, JSON.stringify(st.result.settled));
  assert.equal(problem.answer, 'the ferry timetable melts every August');
  assert.equal(problem.from[0].importId, up.data.id);
  assert.ok(problem.from[0].quote.includes('problem: the ferry timetable melts every August'));
});

test('pdf: extraction works from the bundled function shape, not just the source tree', async () => {
  // Rebuild the deployed shape in a temp dir: lib/extract.mjs esbuild-bundled into functions/, the worker shipped
  // as a file at lib/extract-worker.mjs (netlify.toml included_files), the parsers as loose node_modules.
  const root = mkdtempSync(join(tmpdir(), 'i7-bundle-'));
  try {
    const builderDir = new URL('..', import.meta.url).pathname;
    mkdirSync(join(root, 'functions'), { recursive: true });
    mkdirSync(join(root, 'lib'), { recursive: true });
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    await build({
      entryPoints: [join(builderDir, 'lib', 'extract.mjs')], bundle: true, platform: 'node', format: 'esm', target: 'node22',
      external: ['unpdf', 'fflate', 'parse5'], outfile: join(root, 'functions', 'bundled.mjs'), logLevel: 'silent',
    });
    cpSync(join(builderDir, 'lib', 'extract-worker.mjs'), join(root, 'lib', 'extract-worker.mjs'));
    cpSync(join(builderDir, 'lib', 'extract-core.mjs'), join(root, 'lib', 'extract-core.mjs'));
    for (const pkg of ['unpdf', 'fflate', 'parse5', 'entities']) {
      const src = join(builderDir, 'node_modules', pkg);
      if (existsSync(src)) symlinkSync(src, join(root, 'node_modules', pkg), 'dir');
    }
    const bundled = await import(pathToFileURL(join(root, 'functions', 'bundled.mjs')).href);
    const pdf = await bundled.extractFile({ name: 'paper.pdf', mime: 'application/pdf', bytes: makePdf(['problem: bundled PDF text']) });
    assert.equal(pdf.ok, true, JSON.stringify(pdf));
    assert.ok(pdf.text.includes('problem: bundled PDF text'));
    const txt = await bundled.extractFile({ name: 'notes.txt', mime: 'text/plain', bytes: strToU8('problem: bundled text file') });
    assert.equal(txt.ok, true, JSON.stringify(txt));
    assert.ok(txt.text.includes('problem: bundled text file'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
