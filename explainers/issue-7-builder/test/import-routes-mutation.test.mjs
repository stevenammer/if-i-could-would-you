// Mutation tests for lib/import-routes.mjs (CONTRACT v5 imports), companion to test/imports.test.mjs.
// Written against the repo at commit 3e40402; round 10 corrected four tests after their first run (see
// r10/triage-import-routes.md) and the last test is now a plain regression test for the password capture patch in
// r10/patches-import-routes.diff. Not run by its author; run it with the rest of the suite.
//
// Import audit (every import below, checked against its source at this commit):
//   test, before, after from 'node:test' and assert from 'node:assert/strict': Node builtins, as in every test file.
//   strToU8 from 'fflate': the package test/imports.test.mjs imports for building upload bodies.
//   startServer, waitStatus from './helpers.mjs': exported there (startServer line 12, waitStatus near the end).
//   privacyFlags, findSecrets, redact, validAssessment from '../lib/imports.mjs': all exported functions there
//     (findSecrets, privacyFlags and redact in the privacy section, validAssessment in the assessment section).
//   IMPORT_LIMITS from '../lib/caps.mjs': exported frozen object (maxImports 10, maxTotalBytes 102_400,
//     maxFileBytes 6 * 1024 * 1024, maxConversations 500, sourceMax 40). reserveMicros and limitFor come from the
//     same file: the assess reserve the routes and jobs both use, computed the way they compute it.
// Routes exercised, all registered in lib/import-routes.mjs: POST imports (paste), POST imports/file,
//   POST imports/pick, GET imports, PATCH imports/:id, POST imports/:id/confirm, DELETE imports/:id,
//   POST imports/assess, GET export. Helpers used below (fresh, upload, waitJob, paste, chatExport) are defined
//   in this file, modeled on test/imports.test.mjs. Nothing is imported from the module under test beyond the
//   pure helpers in lib/imports.mjs, which test/imports.test.mjs also imports directly.
//
// Already covered by test/imports.test.mjs, so not repeated here: the paste happy path and its 400s (including a
// 102_401 byte paste and a 41 character source), the basic 11th import 409, trimming that merely happens, the
// privacy flag types and confirm flow, ownership 401/403/404 on small requests, the file formats, zip bombs,
// a 6 MB plus 10 bytes file at 413, chat export happy paths and pick 404s, the vision happy path, the assessment
// happy path and its stage_cap 402, validAssessment basics, and the export masking of ordinary secrets.
// What follows is the edges those tests step over: exact limits, check ordering, duplicates, mid-flow deletes,
// detector thresholds, and the assessment's failure modes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8 } from 'fflate';
import { startServer, waitStatus } from './helpers.mjs';
import { privacyFlags, findSecrets, redact, validAssessment } from '../lib/imports.mjs';
import { IMPORT_LIMITS, reserveMicros, limitFor } from '../lib/caps.mjs';

const MAXB = IMPORT_LIMITS.maxTotalBytes; // 102_400
const MAXF = IMPORT_LIMITS.maxFileBytes; // 6 * 1024 * 1024
const MAXN = IMPORT_LIMITS.maxImports; // 10
// What one import assessment reserves: runImportAssess passes the call's full input size, so this is the reserve at
// maxInputBytes (112_640 bytes in, 2 x 2048 out, flash prices): 137_216 micros, against a See stage cap of 250_000.
const ASSESS_RESERVE = reserveMicros({ call: 'import_assess', tier: 'fast', inputBytes: limitFor('import_assess', 'fast').maxInputBytes });

let s;
before(async () => { s = await startServer({ SEARCH: 'fake' }); });
after(async () => { await s.close(); });

async function fresh(server = s) {
  const client = server.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  return { client, id: data.id };
}
async function upload(server, client, id, name, bytes, extra = {}) {
  const form = new FormData();
  form.append('file', new Blob([bytes]), name);
  for (const [k, v] of Object.entries(extra)) form.append(k, v);
  const r = await fetch(`${server.builderOrigin}/api/projects/${id}/imports/file`, { method: 'POST', headers: client.cookie ? { cookie: client.cookie } : {}, body: form });
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, headers: r.headers };
}
const waitJob = async (client, id) => (await waitStatus(client, id, { timeoutMs: 15_000 })).data;
const paste = (client, id, text, extra = {}) => client.post(`/api/projects/${id}/imports`, { source: 'notes', kind: 'notes', text, ...extra });
const list = async (client, id) => (await client.get(`/api/projects/${id}/imports`)).data;
// A ChatGPT-shaped export with n conversations, modeled on test/helpers/import-fixtures.mjs chatgptExport.
function chatExport(n, textOf = (i) => `problem number ${i}`) {
  const conv = (i) => ({
    id: `c-${i}`, title: `Chat ${i}`, current_node: 'n3', mapping: {
      n1: { id: 'n1', parent: null, children: ['n2'], message: null },
      n2: { id: 'n2', parent: 'n1', children: ['n3'], message: { author: { role: 'user' }, content: { content_type: 'text', parts: [textOf(i)] } } },
      n3: { id: 'n3', parent: 'n2', children: [], message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['Sure.'] } } },
    },
  });
  return Array.from({ length: n }, (_, i) => conv(i + 1));
}

// ------------------------------------------------------------------ the 100 KB text cap, at its edges

test('paste: 102_399 bytes and exactly 102_400 bytes are stored whole; the cap counts bytes, not characters', async () => {
  const { client, id } = await fresh();
  const under = await paste(client, id, 'a'.repeat(MAXB - 1));
  assert.equal(under.status, 201);
  assert.deepEqual([under.data.bytes, under.data.keptBytes, under.data.trimmed], [MAXB - 1, MAXB - 1, false]);
  const other = await fresh();
  const at = await paste(other.client, other.id, 'a'.repeat(MAXB));
  assert.equal(at.status, 201);
  assert.deepEqual([at.data.bytes, at.data.keptBytes, at.data.trimmed], [MAXB, MAXB, false]);
  // 51_200 two-byte characters are exactly the cap and pass; one more character is 2 bytes over and fails,
  // where a character-counting check would have let both through.
  const wide = await fresh();
  assert.equal((await paste(wide.client, wide.id, 'é'.repeat(51_200))).status, 201);
  const wideOver = await fresh();
  const over = await paste(wideOver.client, wideOver.id, 'é'.repeat(51_201));
  assert.equal(over.status, 400);
  assert.equal(over.data.error, 'too_large');
});

test('paste: a JSON body over the 1 MB read limit is refused 413 before the route checks the text at all', async () => {
  const { client, id } = await fresh();
  // readJson (lib/app.mjs) refuses bodies over the route's 1 MB limit with its own words, before readSource,
  // readKind or the 100 KB text check in the paste handler can run.
  const r = await paste(client, id, 'a'.repeat(1_100_000));
  assert.equal(r.status, 413);
  assert.equal(r.data.error, 'too_large');
  assert.equal(r.data.message, 'That was too much text.');
  assert.equal((await list(client, id)).imports.length, 0);
});

test('imports: the shared total fills exactly, then a paste is stored empty; a partial fit keeps only what fits', async () => {
  const { client, id } = await fresh();
  await paste(client, id, 'a'.repeat(60_000));
  const second = await paste(client, id, 'b'.repeat(42_400));
  assert.equal(second.status, 201);
  assert.equal(second.data.trimmed, false, '60_000 plus 42_400 is exactly the total, nothing is cut');
  assert.equal((await list(client, id)).totalBytes, MAXB);
  const none = await paste(client, id, 'x');
  assert.equal(none.status, 201, 'an import that fits nowhere is still stored, saying so');
  assert.deepEqual([none.data.bytes, none.data.keptBytes, none.data.trimmed], [1, 0, true]);
  assert.match(none.data.trimmedNote, /^None of this one fit\./);

  const partial = await fresh();
  await paste(partial.client, partial.id, 'a'.repeat(MAXB - 1));
  const cut = await paste(partial.client, partial.id, 'ab');
  assert.deepEqual([cut.data.bytes, cut.data.keptBytes, cut.data.trimmed], [2, 1, true]);

  const wide = await fresh();
  await paste(wide.client, wide.id, 'a'.repeat(MAXB - 1));
  const split = await paste(wide.client, wide.id, 'é');
  assert.deepEqual([split.data.bytes, split.data.keptBytes, split.data.trimmed], [2, 0, true], 'a character that cannot fit whole is kept not at all, never split');
});

// ------------------------------------------------------------------ the 10 source count, and check order

test('imports: the count cap is the count alone, and the 409 carries the limit', async () => {
  const { client, id } = await fresh();
  for (let i = 0; i < MAXN; i++) assert.equal((await paste(client, id, 'x')).status, 201);
  assert.equal((await list(client, id)).totalBytes, MAXN, 'the byte total is nowhere near its cap');
  const eleventh = await paste(client, id, 'x');
  assert.equal(eleventh.status, 409);
  assert.equal(eleventh.data.error, 'import_cap');
  assert.equal(eleventh.data.maxImports, MAXN);
});

test('paste: at the cap, a bad kind and an oversized text are still 400, both before the count is consulted', async () => {
  const { client, id } = await fresh();
  for (let i = 0; i < MAXN; i++) await paste(client, id, 'x');
  // The paste handler validates source, kind and text size before addImports ever counts.
  assert.equal((await client.post(`/api/projects/${id}/imports`, { source: 'a', kind: 'poem', text: 'x' })).status, 400);
  const big = await paste(client, id, 'a'.repeat(MAXB + 1));
  assert.deepEqual([big.status, big.data.error], [400, 'too_large']);
  assert.equal((await paste(client, id, 'x')).status, 409, 'only a valid paste reaches the count check');
});

test('duplicates: the same paste twice stores two imports; a pick consumes the pending export (redteam D1)', async () => {
  const { client, id } = await fresh();
  const body = { source: 'my notes', kind: 'notes', text: 'problem: cards arrive late' };
  assert.equal((await client.post(`/api/projects/${id}/imports`, body)).status, 201);
  assert.equal((await client.post(`/api/projects/${id}/imports`, body)).status, 201);
  const after2 = (await list(client, id)).imports;
  assert.equal(after2.length, 2);
  assert.deepEqual(after2.map((i) => [i.source, i.kind]), [['my notes', 'notes'], ['my notes', 'notes']]);
  // Picking consumes the pending export: unpicked conversations are not kept. Bringing the
  // same export again and picking again still stores a second copy.
  await upload(s, client, id, 'conversations.json', strToU8(JSON.stringify(chatExport(1))));
  assert.equal((await client.post(`/api/projects/${id}/imports/pick`, { refs: ['c-1'] })).status, 201);
  assert.equal((await client.post(`/api/projects/${id}/imports/pick`, { refs: ['c-1'] })).status, 404);
  await upload(s, client, id, 'conversations.json', strToU8(JSON.stringify(chatExport(1))));
  assert.equal((await client.post(`/api/projects/${id}/imports/pick`, { refs: ['c-1'] })).status, 201);
  assert.equal((await list(client, id)).imports.length, 4);
});

test('pick: duplicate, too many, overlong and non-string refs are 400, and validation runs before the lookup', async () => {
  const { client, id } = await fresh();
  for (const refs of [['c-1', 'c-1'], Array.from({ length: 11 }, (_, i) => `c-${i}`), ['x'.repeat(65)], [42], 'c-1', [null]]) {
    const r = await client.post(`/api/projects/${id}/imports/pick`, { refs });
    assert.equal(r.status, 400, JSON.stringify(refs).slice(0, 50));
    assert.equal(r.data.message, 'Pick 1 to 10 conversations.');
  }
  // Nothing is pending on this project, so a lookup would 404; a malformed pick is still 400, never 404.
  assert.equal((await client.post(`/api/projects/${id}/imports/pick`, { refs: ['ghost', 'ghost'] })).status, 400);
  assert.equal((await client.post(`/api/projects/${id}/imports/pick`, { refs: ['ghost'] })).status, 404);
});

test('pick: the count cap counts imports already stored (8 plus 3 is refused, 8 plus 2 fits exactly)', async () => {
  const { client, id } = await fresh();
  for (let i = 0; i < 8; i++) await paste(client, id, 'x');
  await upload(s, client, id, 'conversations.json', strToU8(JSON.stringify(chatExport(3))));
  const three = await client.post(`/api/projects/${id}/imports/pick`, { refs: ['c-1', 'c-2', 'c-3'] });
  assert.deepEqual([three.status, three.data.error], [409, 'import_cap']);
  assert.equal((await list(client, id)).imports.length, 8, 'a refused pick stores nothing');
  const two = await client.post(`/api/projects/${id}/imports/pick`, { refs: ['c-1', 'c-2'] });
  assert.equal(two.status, 201);
  assert.equal((await list(client, id)).imports.length, 10);
});

test('pick: exactly 10 conversations from one export all store', async () => {
  const { client, id } = await fresh();
  const up = await upload(s, client, id, 'conversations.json', strToU8(JSON.stringify(chatExport(10))));
  assert.equal(up.status, 200);
  assert.equal(up.data.conversations.length, 10);
  const picked = await client.post(`/api/projects/${id}/imports/pick`, { refs: up.data.conversations.map((c) => c.ref) });
  assert.equal(picked.status, 201);
  assert.equal(picked.data.imports.length, 10);
  assert.ok(picked.data.imports.every((i) => i.kind === 'chat'));
});

test('chat exports: only the first 500 conversations are offered, and the 501st cannot be picked', async () => {
  const { client, id } = await fresh();
  const up = await upload(s, client, id, 'conversations.json', strToU8(JSON.stringify(chatExport(501))));
  assert.equal(up.status, 200);
  assert.equal(up.data.conversations.length, IMPORT_LIMITS.maxConversations);
  assert.equal(up.data.conversations.at(-1).ref, 'c-500');
  assert.equal((await client.post(`/api/projects/${id}/imports/pick`, { refs: ['c-501'] })).status, 404);
  assert.equal((await client.post(`/api/projects/${id}/imports/pick`, { refs: ['c-500'] })).status, 201);
});

test('chat exports: a conversation longer than 100 KB is trimmed in pending and picked at exactly the cap', async () => {
  const { client, id } = await fresh();
  const up = await upload(s, client, id, 'conversations.json', strToU8(JSON.stringify(chatExport(1, () => 'x'.repeat(150_000)))));
  assert.equal(up.status, 200);
  assert.ok(up.data.conversations[0].bytes > MAXB, 'the offered size is the conversation as exported');
  const picked = await client.post(`/api/projects/${id}/imports/pick`, { refs: ['c-1'] });
  assert.equal(picked.status, 201);
  assert.equal(picked.data.imports[0].keptBytes, MAXB);
  assert.equal(picked.data.imports[0].bytes, MAXB, 'what was stored is the trimmed text, so its size is the cap');
});

// ------------------------------------------------------------------ the 6 MB file cap, at its edges

test('files: exactly 6 MB is accepted, and 6 MB plus one byte is 413', async () => {
  const { client, id } = await fresh();
  const at = await upload(s, client, id, 'big.txt', new Uint8Array(MAXF).fill(97));
  assert.equal(at.status, 201, JSON.stringify(at.data).slice(0, 120));
  assert.equal(at.data.keptBytes, MAXB, 'the text is kept up to the shared 100 KB total');
  assert.equal(at.data.trimmed, true);
  const over = await fresh();
  const r = await upload(s, over.client, over.id, 'big.txt', new Uint8Array(MAXF + 1).fill(97));
  assert.deepEqual([r.status, r.data.error], [413, 'too_large']);
  assert.equal((await list(over.client, over.id)).imports.length, 0);
});

test('files: the body cap fires on a padded form and on a non-form body, before parsing or type checks', async () => {
  const { client, id } = await fresh();
  // The file itself is tiny; the request body around it is over 6 MB plus the 64 KB slack the route allows.
  const padded = new FormData();
  padded.append('file', new Blob([strToU8('hi')]), 'a.txt');
  padded.append('pad', 'x'.repeat(MAXF + 1024 * 1024));
  const p = await fetch(`${s.builderOrigin}/api/projects/${id}/imports/file`, { method: 'POST', headers: { cookie: client.cookie }, body: padded });
  assert.equal(p.status, 413);
  assert.equal((await p.json()).error, 'too_large');
  // A non-multipart body this large is 413 too: the content-length check runs before the content-type check.
  const plain = await fetch(`${s.builderOrigin}/api/projects/${id}/imports/file`, { method: 'POST', headers: { cookie: client.cookie, 'content-type': 'text/plain' }, body: 'x'.repeat(MAXF + 1024 * 1024) });
  assert.equal(plain.status, 413);
  assert.equal((await plain.json()).error, 'too_large');
  assert.equal((await list(client, id)).imports.length, 0);
});

test('files: session, adulthood and ownership run before the size checks, and size runs before the file is read', async () => {
  const { client, id } = await fresh();
  const big = new Uint8Array(MAXF + 1024 * 1024).fill(97);
  assert.equal((await upload(s, s.client(), id, 'big.txt', big)).status, 401, 'no session beats oversized');
  const minor = s.client();
  await minor.post('/api/session', { turnstileToken: 't', adult: false });
  assert.equal((await upload(s, minor, id, 'big.txt', big)).status, 403, 'under 18 beats oversized');
  const other = await fresh();
  assert.equal((await upload(s, other.client, id, 'big.txt', big)).status, 404, 'someone else beats oversized');
  const xyz = await upload(s, client, id, 'big.xyz', big);
  assert.deepEqual([xyz.status, xyz.data.error], [413, 'too_large'], 'an oversized file of an unreadable type is 413, not 400: it is never extracted');
});

test('files: a bad kind and an overlong source on an upload are 400, and nothing is stored', async () => {
  const { client, id } = await fresh();
  assert.equal((await upload(s, client, id, 'a.txt', strToU8('hi'), { kind: 'poem' })).status, 400);
  assert.equal((await upload(s, client, id, 'a.txt', strToU8('hi'), { source: 'x'.repeat(41) })).status, 400);
  assert.equal((await list(client, id)).imports.length, 0);
});

test('files: an image at the import cap is refused 409 and no vision call is made', async () => {
  const { client, id } = await fresh();
  for (let i = 0; i < MAXN; i++) await paste(client, id, 'x');
  const before = s.calls().length;
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0]);
  const r = await upload(s, client, id, 'note.png', png);
  assert.deepEqual([r.status, r.data.error], [409, 'import_cap']);
  assert.equal(s.calls().length, before, 'the count is checked before the vision job exists');
});

// ------------------------------------------------------------------ privacy flags at their thresholds

test('privacy: a labeled password needs a value of four characters (three is not flagged, four is)', () => {
  assert.ok(!privacyFlags('password: abc').some((f) => f.type === 'password'), 'a 3 character value is under the detector minimum');
  assert.deepEqual(privacyFlags('password: abcd'), [{ type: 'password', excerpt: 'abcd****' }]);
  assert.ok(!privacyFlags('pin: 123').some((f) => f.type === 'password'));
  assert.deepEqual(privacyFlags('pin: 1234'), [{ type: 'password', excerpt: '1234****' }]);
});

test('privacy: a labeled account number needs six digits (five is not flagged, six is)', () => {
  // Both detectors put the labeled floor at six digits. The vendored labeled account pattern takes 6 to 17 digits,
  // and the pattern in lib/imports.mjs keeps any capture with 6 or more digits (its capture counts characters,
  // spaces and dashes included, so it needs seven characters but only six digits). Round 10: the first version of
  // this test read the imports.mjs capture as a seven digit floor and said six is not flagged; six is flagged.
  assert.ok(!privacyFlags('account 12345').some((f) => f.type === 'account'), 'five digits is under both floors');
  assert.ok(privacyFlags('account 123456').some((f) => f.type === 'account'), 'six digits is the labeled floor');
  assert.ok(privacyFlags('account 1234567').some((f) => f.type === 'account'));
});

test('privacy: findings stop at 50, however much more the text holds', () => {
  const text = Array.from({ length: 60 }, (_, i) => 'user' + i + '@mailbox.' + 'org').join(' ');
  const found = findSecrets(text);
  assert.equal(found.length, 50);
  assert.equal(privacyFlags(text).length, 50);
});

test('privacy: flags are worked out on the kept text, so a secret past the trim point is not flagged', async () => {
  const { client, id } = await fresh();
  await paste(client, id, 'a'.repeat(MAXB - 10));
  const secret = '0123456789 password: hunter22 and more';
  const cut = await paste(client, id, secret);
  assert.equal(cut.status, 201);
  assert.equal(cut.data.keptBytes, 10, 'only the digits fit');
  assert.deepEqual(cut.data.privacy, { flags: [] }, 'the password never made it into what is kept');
  assert.equal(cut.data.sendable, true);
  const whole = await fresh();
  const kept = await paste(whole.client, whole.id, secret);
  assert.ok(kept.data.privacy.flags.some((f) => f.type === 'password'), 'the same text, kept whole, is flagged');
  assert.equal(kept.data.sendable, false);
});

test('privacy: a secret in the source label is refused as private_info, and the length check runs first', async () => {
  const { client, id } = await fresh();
  // The label is screened by privacyCheck on this route (readSource, after the length check). The address uses a
  // real shaped domain on purpose: example.com is the detector's reserved fictional domain and passes by design,
  // which is what the first version of this test tripped on.
  const labeled = await client.post(`/api/projects/${id}/imports`, { source: 'maya@mailbox.' + 'org', kind: 'notes', text: 'hello there' });
  assert.deepEqual([labeled.status, labeled.data.error], [400, 'private_info']);
  const long = await client.post(`/api/projects/${id}/imports`, { source: `${'a'.repeat(30)}@example.com`, kind: 'notes', text: 'hello there' });
  assert.deepEqual([long.status, long.data.error], [400, 'bad_request'], 'over 40 characters is the length refusal, not the privacy one');
  assert.equal((await paste(client, id, 'hello there', { source: 'a'.repeat(40) })).status, 201, 'exactly 40 characters is a legal label');
  assert.equal((await list(client, id)).imports.length, 1, 'only the legal paste stored');
});

// ------------------------------------------------------------------ delete, including mid-flow

test('delete: frees both the count and the bytes; an import id from a sibling project is 404 everywhere', async () => {
  const { client, id } = await fresh();
  const big = (await paste(client, id, 'a'.repeat(MAXB))).data;
  const starved = await paste(client, id, 'hello');
  assert.equal(starved.data.keptBytes, 0);
  assert.equal((await client.del(`/api/projects/${id}/imports/${big.id}`)).status, 200);
  const fed = await paste(client, id, 'hello');
  assert.deepEqual([fed.data.keptBytes, fed.data.trimmed], [5, false], 'the freed bytes are usable again');

  const full = await fresh();
  const ids = [];
  for (let i = 0; i < MAXN; i++) ids.push((await paste(full.client, full.id, 'x')).data.id);
  assert.equal((await paste(full.client, full.id, 'x')).status, 409);
  await full.client.del(`/api/projects/${full.id}/imports/${ids[0]}`);
  assert.equal((await paste(full.client, full.id, 'x')).status, 201, 'the freed slot is usable again');

  // Same owner, two projects: the id is real, but not on this project.
  const owner = s.client();
  await owner.post('/api/session', { turnstileToken: 't', adult: true });
  const a = (await owner.post('/api/projects', { skin: 'forum' })).data.id;
  const b = (await owner.post('/api/projects', { skin: 'forum' })).data.id;
  const imp = (await paste(owner, a, 'hello there')).data;
  assert.equal((await owner.req('PATCH', `/api/projects/${b}/imports/${imp.id}`, { source: 'x' })).status, 404);
  assert.equal((await owner.post(`/api/projects/${b}/imports/${imp.id}/confirm`, {})).status, 404);
  assert.equal((await owner.del(`/api/projects/${b}/imports/${imp.id}`)).status, 404);
  assert.equal((await owner.del(`/api/projects/${a}/imports/not-a-uuid`)).status, 404, 'a malformed id is 404, not 400');
  assert.equal((await list(owner, a)).imports.length, 1, 'the import itself is untouched');
});

test('delete mid-flow: the assessment loses its only sendable import, and the export calls a deleted import removed', async () => {
  const { client, id } = await fresh();
  const imp = (await paste(client, id, 'problem: cards arrive late\nbetter: the card shows on the day')).data;
  await client.del(`/api/projects/${id}/imports/${imp.id}`);
  assert.deepEqual([(await client.post(`/api/projects/${id}/imports/assess`, {})).status], [409], 'nothing sendable is left to check');

  const gone = await fresh();
  const assessed = (await paste(gone.client, gone.id, 'problem: cards arrive late\nbetter: the card shows on the day')).data;
  s.setScript([]);
  assert.equal((await gone.client.post(`/api/projects/${gone.id}/imports/assess`, {})).status, 202);
  assert.equal((await waitJob(gone.client, gone.id)).status, 'done');
  await gone.client.del(`/api/projects/${gone.id}/imports/${assessed.id}`);
  const md = (await gone.client.get(`/api/projects/${gone.id}/export?format=md`)).data;
  assert.ok(md.includes('an import you removed'), 'context.md names the missing source instead of inventing one');
});

// ------------------------------------------------------------------ the assessment and its failure modes

test('assess: a project with no imports at all is 409 nothing_to_assess and makes no call', async () => {
  const { client, id } = await fresh();
  const before = s.calls().length;
  const r = await client.post(`/api/projects/${id}/imports/assess`, {});
  assert.deepEqual([r.status, r.data.error], [409, 'nothing_to_assess']);
  assert.equal(s.calls().length, before);
});

test('assess: a provider failure settles one full reserve against the See stage, so the retry is refused by the stage cap', async () => {
  const { client, id } = await fresh();
  // Dec 11 repair: the paste itself auto-assesses, so script the failures first and let the
  // auto-assess be the failing check this test measures.
  s.setScript(Array.from({ length: 12 }, () => ({ kind: 'status', status: 503, message: 'overloaded' })));
  const pasted = await paste(client, id, 'problem: cards arrive late');
  const first = { status: 202, data: { jobId: pasted.data.assessmentState?.jobId } };
  assert.ok(first.data.jobId, 'paste auto-assess started the check');
  assert.equal((await waitJob(client, id)).status, 'failed');
  assert.equal((await list(client, id)).assessedAt, null, 'a failed check is not an assessment');
  // A scripted 503 is a sent error, and a sent error settles at its full reserve (plan 6.22 item 6). The assess job
  // reserves at the call's full input size, so one settled call is the whole ASSESS_RESERVE against the 250_000 See
  // cap. The ladder never makes a second call: the stage check inside the job refuses it first, which is also why
  // only one of the twelve scripted failures is ever consumed.
  assert.equal(s.calls().length, 1, 'the stage cap stops the job before a second provider call');
  const settled = (await s.ctx.sql("SELECT COALESCE(SUM(actual_micros), 0)::bigint AS s FROM reservations WHERE idempotency_key LIKE $1 AND state = 'settled'", [`job:${first.data.jobId}:%`]))[0].s;
  assert.equal(Number(settled), ASSESS_RESERVE, 'the failed check settled exactly one full reserve, no more');
  // The retry is refused 402 stage_cap, not 409 assess_cap: the route checks the five check count first and it
  // passes (the failed job is one of the five), then the stage check sees one settled reserve plus one more
  // ASSESS_RESERVE of headroom needed, which is over the cap. No second job is created.
  const retry = await client.post(`/api/projects/${id}/imports/assess`, {});
  assert.deepEqual([retry.status, retry.data.error], [402, 'stage_cap']);
  const jobs = (await s.ctx.sql("SELECT COUNT(*)::int AS n FROM jobs WHERE project_id = $1 AND kind = 'import_assess'", [id]))[0].n;
  assert.equal(jobs, 1, 'the failed job counts toward the five, and the refused retry made no job');
});

test('assess: the sixth check is 409 assess_cap, and nothing_to_assess is still checked first', async () => {
  const { client, id } = await fresh();
  s.setScript([]);
  const imp = (await paste(client, id, 'problem: cards arrive late')).data;
  // Dec 11 repair: the paste auto-assesses (check 1); four manual checks reach the cap of five.
  assert.equal((await waitJob(client, id)).status, 'done', 'check 1 (auto-assess on paste)');
  for (let i = 1; i < 5; i++) {
    s.setScript([]);
    assert.equal((await client.post(`/api/projects/${id}/imports/assess`, {})).status, 202, `check ${i + 1}`);
    assert.equal((await waitJob(client, id)).status, 'done');
  }
  const sixth = await client.post(`/api/projects/${id}/imports/assess`, {});
  assert.deepEqual([sixth.status, sixth.data.error], [409, 'assess_cap']);
  await client.del(`/api/projects/${id}/imports/${imp.id}`);
  const empty = await client.post(`/api/projects/${id}/imports/assess`, {});
  assert.deepEqual([empty.status, empty.data.error], [409, 'nothing_to_assess'], 'with nothing sendable, that refusal wins over the cap');
});

test('assessment checks: settled, open and assumption lists are capped, and a quote needs three characters', () => {
  const imports = [{ id: 'i1', text: 'alpha beta gamma delta' }];
  const out = validAssessment({
    maturity: 'spec',
    settled: Array.from({ length: 61 }, (_, i) => ({ key: `k${i}`, answer: 'alpha', from: [{ importId: 'i1', quote: 'alpha' }] })),
    open: Array.from({ length: 41 }, (_, i) => ({ key: `o${i}`, question: 'What about it?' })),
    assumptions: Array.from({ length: 21 }, (_, i) => ({ text: `assumption ${i}`, from: [] })),
    conflicts: [], opportunities: [], inferred: [],
  }, imports);
  assert.equal(out.settled.length, 60);
  assert.equal(out.open.length, 40);
  assert.equal(out.assumptions.length, 20);
  const short = validAssessment({
    maturity: 'idea',
    settled: [
      { key: 'a', answer: 'x', from: [{ importId: 'i1', quote: 'al' }] },
      { key: 'b', answer: 'alp', from: [{ importId: 'i1', quote: 'alp' }] },
    ],
    open: [], assumptions: [], conflicts: [], opportunities: [], inferred: [],
  }, imports);
  assert.deepEqual(short.settled.map((x) => x.key), ['b'], 'a two character quote is too short to count as a quote');
  assert.equal(short.inferred.length, 1, 'the unquotable claim lands in inferred');
});

// Regression test for the password capture patch (r10/patches-import-routes.diff). The detector in lib/imports.mjs
// used to capture a labeled password value as [^\s"']{4,128}, so findSecrets returned at most 128 characters of it
// and redact() could only replace that captured part: the rest of the password stayed readable in any file
// exportFiles() masks with these values (the raw imports file in an export that includes them, and anything
// quoting the text). The capture now runs to the value's real end.
test('privacy: a password longer than the old capture limit is masked in full, not just its first 128 characters', () => {
  const text = `password: ${'x'.repeat(200)}`;
  const found = findSecrets(text);
  assert.equal(found.length, 1);
  const masked = redact(text, found.map((f) => f.value));
  assert.ok(!masked.includes('x'.repeat(20)), 'no readable run of the password survives masking');
});
