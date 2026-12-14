// Mutation tests for lib/extract.mjs, lib/extract-core.mjs and lib/extract-worker.mjs (round 9, job 3).
// These are NEW cases at the unit level: test/imports.test.mjs already covers the import flow end to end
// (the formats read as text through the API, script text kept out of HTML, a damaged PDF, an empty file,
// a 60 MB docx bomb, a 1001-entry zip, the 1 ms worker timeout, declared entities never expanded, and
// readZip stopping a high-ratio zip by counted bytes), so everything here pins a boundary, an ordering,
// an exact error code, or a dispatch decision those tests would let a mutation through. Each section names
// the mutation it kills (an operator flip, a constant change, a removed check, a swapped branch order).
//
// Import audit (every import verified against the source at commit 3e40402):
//   node:test, node:assert/strict: builtins, the repo's test style.
//   fflate (zipSync, strToU8): a package.json dependency; test/imports.test.mjs imports the same names.
//   ../lib/extract-core.mjs: TEXT_EXTS, IMAGE_EXTS, ExtractError, extOf, cleanText, looksLikeText,
//     decodeEntities, readZip, isZip, docxText, odtText, xmlText, htmlText, rtfText, chatExport,
//     extractCore, unsupported. Each is an export declaration in lib/extract-core.mjs.
//   ../lib/extract.mjs: extractFile, its only export.
// Nothing else is imported. Helpers live in this file. Round 10 triage: two tests in this file failed
// against the real code and both were the test's fault (the odtText fixture was bare content.xml, not
// an ODT archive; the isZip test assumed a fourth byte the code never checks). Both are fixed below,
// and the fixed assertions were verified against the real lib/extract-core.mjs in a scratch harness.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import {
  TEXT_EXTS, IMAGE_EXTS, ExtractError, extOf, cleanText, looksLikeText, decodeEntities, readZip, isZip,
  docxText, odtText, xmlText, htmlText, rtfText, chatExport, extractCore, unsupported,
} from '../lib/extract-core.mjs';
import { extractFile } from '../lib/extract.mjs';

const u8 = (s) => strToU8(s);
const cat = (...parts) => {
  const list = parts.map((p) => (typeof p === 'string' ? u8(p) : p));
  const out = new Uint8Array(list.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of list) { out.set(p, o); o += p.length; }
  return out;
};
const rejects = async (promise, code, message) => {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof ExtractError, `expected an ExtractError, got ${e}`);
    assert.equal(e.code, code);
    if (message !== undefined) assert.equal(e.message, message);
    return true;
  });
};
const docxWith = (documentXml, extra = {}) => zipSync({ 'word/document.xml': u8(documentXml), ...extra });
const odtWith = (contentXml) => zipSync({ 'content.xml': u8(contentXml) });
const para = (inner) => `<w:p><w:r>${inner}</w:r></w:p>`;
const wt = (text) => `<w:t>${text}</w:t>`;
const claudeConv = (uuid, name, texts) => ({ uuid, name, chat_messages: texts.map((text, i) => ({ sender: i % 2 ? 'assistant' : 'human', text })) });

// ---------------------------------------------------------- 1. extOf (kills: the {1,12} bound loosened,
// the case fold removed, the end anchor removed so a suffix in the middle of the name counts)

test('extOf: the last extension wins, case folds, and the length bound is 12', () => {
  assert.equal(extOf('a.TXT'), 'txt');
  assert.equal(extOf('archive.tar.gz'), 'gz');
  assert.equal(extOf('noext'), '');
  assert.equal(extOf('trailing.'), '');
  assert.equal(extOf('a.t xt'), '');
  assert.equal(extOf('a.b-c'), '');
  assert.equal(extOf('x.abcdefghijkl'), 'abcdefghijkl');
  assert.equal(extOf('x.abcdefghijklm'), '');
  assert.equal(extOf('.txt'), 'txt');
  assert.equal(extOf(''), '');
  assert.equal(extOf(null), '');
  assert.equal(extOf(undefined), '');
});

test('extOf: the dispatch sets hold the extensions the dispatcher branches on', () => {
  for (const e of ['docx', 'odt', 'pdf', 'rtf', 'html', 'xml', 'json', 'zip']) assert.ok(TEXT_EXTS.has(e) || e === 'zip', e);
  for (const e of ['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic']) assert.ok(IMAGE_EXTS.has(e), e);
  assert.ok(!TEXT_EXTS.has('zip'), 'zip is dispatched by its own branch, not the text set');
});

// ---------------------------------------------------------- 2. Dispatch (kills: branch order swapped,
// the image mime half of the first check removed, the no-extension text sniff removed)

test('dispatch: an image is decided by magic bytes, not its name or mime (redteam D5)', async () => {
  // A script/text file named as a picture is refused before any vision call.
  await rejects(extractCore({ name: 'PHOTO.PNG', bytes: u8('not a png at all') }), 'parse');
  await rejects(extractCore({ name: 'x.txt', mime: 'image/png', bytes: u8('plain words') }), 'parse');
  await rejects(extractCore({ name: 'x.heic', bytes: new Uint8Array([0, 1, 2]) }), 'parse');
  await rejects(extractCore({ name: 'noext', mime: 'image/webp', bytes: new Uint8Array([0]) }), 'parse');
  // A real PNG (1x1 IHDR) reads as an image even under a text name, with sniffed mime.
  const png = cat(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]), 'IHDR',
    new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0]));
  const got = await extractCore({ name: 'note.txt', bytes: png });
  assert.equal(got.type, 'image');
  assert.equal(got.mime, 'image/png');
  assert.equal(got.width, 1);
  assert.equal(got.height, 1);
});

test('dispatch: the last extension decides, so a text file named .pdf goes down the PDF path', async () => {
  await rejects(extractCore({ name: 'notes.txt.pdf', bytes: u8('just some words') }), 'parse');
  const back = await extractCore({ name: 'notes.pdf.txt', bytes: u8('%PDF-1.4 not really a pdf') });
  assert.equal(back.type, 'text');
  assert.equal(back.text, '%PDF-1.4 not really a pdf', 'the same bytes under a .txt name are just text');
});

test('dispatch: an unknown extension is rescued by a text mime and refused without one', async () => {
  const ok = await extractCore({ name: 'thing.zzz', mime: 'text/plain', bytes: u8('rescued words') });
  assert.equal(ok.type, 'text');
  assert.equal(ok.text, 'rescued words');
  await rejects(extractCore({ name: 'thing.zzz', bytes: u8('plain words') }), 'unsupported', "We can't read .zzz files yet. Paste the text or save it as PDF or a doc.");
});

test('dispatch: no extension and no mime sniffs the bytes, and binary bytes get the generic refusal', async () => {
  const ok = await extractCore({ name: 'README', bytes: u8('extensionless words') });
  assert.equal(ok.text, 'extensionless words');
  await rejects(extractCore({ name: 'blob', bytes: new Uint8Array([1, 0, 2, 0, 3]) }), 'unsupported', unsupported(''));
});

test('dispatch: a 13 character extension falls through to the no-extension sniff', async () => {
  const ok = await extractCore({ name: 'data.abcdefghijklm', bytes: u8('words with a long tail') });
  assert.equal(ok.type, 'text');
  await rejects(extractCore({ name: 'data.abcdefghijklm', bytes: new Uint8Array([9, 0, 9]) }), 'unsupported', "We can't read that file yet. Paste the text or save it as PDF or a doc.");
});

// ---------------------------------------------------------- 3. Declared type lying about the bytes
// (kills: a sniff-the-content rewrite of any branch, looksLikeText added to or removed from a branch)

test('lying type: zip bytes named .txt are refused as unparseable, not read as an archive', async () => {
  const zip = zipSync({ 'a.txt': u8('hello inside') });
  await rejects(extractCore({ name: 'evil.txt', bytes: zip }), 'parse');
});

test('lying type: HTML named .txt comes back raw, and text named .html comes back parsed', async () => {
  const raw = await extractCore({ name: 'page.txt', bytes: u8('<p>hi</p>') });
  assert.equal(raw.text, '<p>hi</p>');
  const parsed = await extractCore({ name: 'page.html', bytes: u8('<p>hi</p>') });
  assert.equal(parsed.text, 'hi');
  const md = await extractCore({ name: 'page.md', bytes: u8('<p>hi</p>') });
  assert.equal(md.text, '<p>hi</p>', 'markdown is a text kind: its HTML is not parsed');
});

test('lying type: plain text named .docx is a parse failure, never text', async () => {
  // The exact message depends on whether the zip reader throws on garbage or finds no entries, so this
  // pins the code only; both paths in readZip and docxText produce code 'parse'.
  await rejects(extractCore({ name: 'fake.docx', bytes: u8('definitely not a zip') }), 'parse');
});

test('lying type: a chat export named .txt is plain text, not a conversation', async () => {
  const json = JSON.stringify([claudeConv('u1', 'T', ['hello there'])]);
  const r = await extractCore({ name: 'export.txt', bytes: u8(json) });
  assert.equal(r.type, 'text');
  assert.ok(r.text.includes('"chat_messages"'));
});

// Dec 11 repair (Track A1): this test previously pinned the SUSPECTED bug it named — zip bytes renamed
// .json were decoded as garbage "text" (stored file names surfacing), where the same bytes named .txt were
// refused. Magic-byte dispatch now refuses zip bytes under any text name as the archive they are, so the
// assertion flips to the honest refusal; that is the behavior change the SUSPECTED note asked for.
test('lying type: zip bytes named .json are refused as an archive, not decoded as text', async () => {
  const zip = zipSync({ 'inner-name.txt': u8('hello inside') });
  await rejects(extractCore({ name: 'sneaky.json', bytes: zip }), 'parse',
    'That file is really a zip archive, not a .json file. Unzip it and bring the file inside, or paste the text.');
});

test('lying type: invalid JSON named .json falls back to the raw text, and valid non-chat JSON stays raw', async () => {
  const bad = await extractCore({ name: 'a.json', bytes: u8('{not json') });
  assert.equal(bad.type, 'text');
  assert.equal(bad.text, '{not json');
  const plain = await extractCore({ name: 'a.json', bytes: u8('{"a": 1}') });
  assert.equal(plain.text, '{"a": 1}', 'the raw JSON is the text, not a re-printed version');
  const nul = await extractCore({ name: 'a.json', bytes: u8('null') });
  assert.equal(nul.text, 'null');
  const arr = await extractCore({ name: 'a.json', bytes: u8('[]') });
  assert.equal(arr.text, '[]');
  const str = await extractCore({ name: 'a.json', bytes: u8('"just a string"') });
  assert.equal(str.text, '"just a string"');
});

// ---------------------------------------------------------- 4. looksLikeText (kills: <= flipped to <,
// the max(2, ...) floor removed, the sample window widened or narrowed, the NUL check dropped)

test('looksLikeText: the sample is the first 64 KB, and a NUL inside it refuses the file', () => {
  const atEdge = cat('a'.repeat(65535), new Uint8Array([0]));
  assert.equal(looksLikeText(atEdge), false, 'a NUL at the last sampled byte is seen');
  const pastEdge = cat('a'.repeat(65536), new Uint8Array([0]));
  assert.equal(looksLikeText(pastEdge), true, 'a NUL one byte past the sample is not seen');
  assert.equal(looksLikeText(new Uint8Array()), true, 'an empty sample passes, which is why empty files reach the empty error');
});

test('looksLikeText: the replacement budget is max(2, a thousandth of the sample)', () => {
  const ff = new Uint8Array([0xff]);
  assert.equal(looksLikeText(cat('a', ff, 'a', ff)), true, 'two bad characters in a short sample are allowed');
  assert.equal(looksLikeText(cat('a', ff, 'a', ff, 'a', ff)), false, 'three are not');
  const base = 'a'.repeat(2994);
  assert.equal(looksLikeText(cat(base, ff, 'aaa', ff, 'aaa', ff)), true, 'three bad in about 3000 characters are at the budget');
  assert.equal(looksLikeText(cat(base, ff, 'aaa', ff, 'aaa', ff, 'a', ff)), false, 'four bad in about 3000 characters pass it');
});

test('looksLikeText at the dispatcher: a NUL past 64 KB is stripped by cleaning, a NUL early is refused', async () => {
  const deep = cat('a'.repeat(65536), new Uint8Array([0]), 'the tail');
  const r = await extractCore({ name: 'deep.txt', bytes: deep });
  assert.equal(r.type, 'text');
  assert.ok(!r.text.includes('\u0000'), 'the NUL never reaches the reader');
  assert.ok(r.text.endsWith('the tail'));
  await rejects(extractCore({ name: 'early.txt', bytes: cat('a'.repeat(100), new Uint8Array([0]), 'tail') }), 'parse');
});

// ---------------------------------------------------------- 5. cleanText (kills: the newline collapse
// constant changed, the BOM anchor made global, the trailing-space rule widened to leading spaces)

test('cleanText: a BOM is stripped only at the very start', () => {
  assert.equal(cleanText('\uFEFFhello'), 'hello');
  assert.equal(cleanText('a\uFEFFb'), 'a\uFEFFb');
});

test('cleanText: newline runs collapse to exactly three, and carriage returns become newlines', () => {
  assert.equal(cleanText('a\r\nb\rc'), 'a\nb\nc');
  assert.equal(cleanText('a\n\n\nb'), 'a\n\n\nb');
  assert.equal(cleanText('a\n\n\n\nb'), 'a\n\n\nb');
  assert.equal(cleanText('a\n\n\n\n\n\n\nb'), 'a\n\n\nb');
});

test('cleanText: trailing spaces before a newline go, leading spaces stay, control characters go', () => {
  assert.equal(cleanText('a  \nb'), 'a\nb');
  assert.equal(cleanText('a\t\nb'), 'a\nb');
  assert.equal(cleanText('a\n  b'), 'a\n  b');
  assert.equal(cleanText('a\x00b\x07c\x0Bd\x7Fe'), 'abcde');
  assert.equal(cleanText('a\tb\nc'), 'a\tb\nc', 'tabs and newlines are reader text and stay');
});

// ---------------------------------------------------------- 6. decodeEntities (kills: the entity set
// widened to the full HTML list, the numeric range check removed, the name length bound changed)

test('decodeEntities: only the five XML entities decode, and matching is case-insensitive', () => {
  assert.equal(decodeEntities('&lt;&gt;&amp;&quot;&apos;&nbsp;'), '<>&"\' ');
  assert.equal(decodeEntities('&copy;'), '&copy;', 'the HTML entity set is not used here');
  assert.equal(decodeEntities('&AMP;'), '&');
  assert.equal(decodeEntities('&a;'), '&a;', 'a one letter name never matches');
  assert.equal(decodeEntities('&abcdefg;'), '&abcdefg;', 'a seven letter name never matches');
});

test('decodeEntities: numeric references decode inside the code point range and vanish outside it', () => {
  assert.equal(decodeEntities('&#65;'), 'A');
  assert.equal(decodeEntities('&#x41;'), 'A');
  assert.equal(decodeEntities('&#X41;'), 'A');
  assert.equal(decodeEntities('&#0;'), '');
  assert.equal(decodeEntities('&#x0;'), '');
  assert.equal(decodeEntities('&#1114111;'), String.fromCodePoint(0x10ffff));
  assert.equal(decodeEntities('&#1114112;'), '');
  assert.equal(decodeEntities('&#x110000;'), '');
  assert.equal(decodeEntities('&#65'), '&#65', 'no semicolon, no decode');
});

// ---------------------------------------------------------- 7. htmlText (kills: a member removed from
// SKIP or BLOCK, the walk made recursive, anchor hrefs surfaced as text)

test('htmlText: a page that is only a script, only a style, or only a title has no reader text', async () => {
  assert.equal(htmlText('<script>var x = 1;</script>'), '');
  assert.equal(htmlText('<style>p { color: red; }</style>'), '');
  assert.equal(htmlText('<html><head><title>Only a Title</title></head><body></body></html>').trim(), '');
  await rejects(extractCore({ name: 's.html', bytes: u8('<script>var x = 1;</script>') }), 'empty');
  await rejects(extractCore({ name: 't.html', bytes: u8('<html><head><title>Only a Title</title></head><body></body></html>') }), 'empty');
});

test('htmlText: block elements are wrapped in single newlines and a br makes two', () => {
  assert.equal(htmlText('<p>hi</p>'), '\nhi\n');
  assert.equal(htmlText('a<br>b'), 'a\n\nb');
});

test('htmlText: malformed and misnested markup still gives up its text in order', () => {
  const unclosed = htmlText('<div><p>one<p>two</div>three');
  assert.ok(unclosed.includes('one') && unclosed.includes('two') && unclosed.includes('three'));
  assert.ok(unclosed.indexOf('one') < unclosed.indexOf('two') && unclosed.indexOf('two') < unclosed.indexOf('three'));
  const misnested = htmlText('<b><i>bold italic</b> plain</i>');
  assert.ok(misnested.includes('bold italic') && misnested.includes('plain'));
});

test('htmlText: template, svg, iframe and noscript content is not reader text', () => {
  assert.ok(!htmlText('<template><p>tmpl words</p></template><p>real</p>').includes('tmpl words'));
  assert.ok(!htmlText('<svg><text>svg words</text></svg><p>real</p>').includes('svg words'));
  assert.ok(!htmlText('<iframe>fallback words</iframe><p>real</p>').includes('fallback words'));
  assert.ok(!htmlText('<noscript>noscript words</noscript><p>real</p>').includes('noscript words'));
  assert.ok(htmlText('<template><p>tmpl words</p></template><p>real</p>').includes('real'));
});

test('htmlText: link text is kept, the href and image alt text never surface', () => {
  const linked = htmlText('<p>see <a href="https://example.com/secret-path">the guide</a> now</p>');
  assert.ok(linked.includes('the guide'));
  assert.ok(!linked.includes('example.com'), 'the URL is not reader text');
  assert.ok(!htmlText('<img alt="alt words here"><p>real</p>').includes('alt words'));
  const anchored = htmlText('<a href="#">click<script>evil()</script></a>');
  assert.ok(anchored.includes('click') && !anchored.includes('evil'));
});

test('htmlText: comments are not reader text, and HTML entities decode the full HTML set', () => {
  assert.ok(!htmlText('<!-- secret comment --><p>shown</p>').includes('secret comment'));
  assert.equal(htmlText('<p>fish &amp; chips &copy; 2026</p>').trim(), 'fish & chips © 2026');
});

test('htmlText: deep nesting does not overflow the stack, and pre formatting is not preserved', () => {
  const deep = '<div>'.repeat(5000) + 'deep words' + '</div>'.repeat(5000);
  assert.ok(htmlText(deep).includes('deep words'));
  assert.equal(htmlText('<pre>a   b</pre>').trim(), 'a b');
});

// ---------------------------------------------------------- 8. Markdown and plain text (kills: front
// matter stripping added to the text path, entity decoding added to plain text)

test('markdown: front matter is reader text and comes back untouched', async () => {
  const r = await extractCore({ name: 'a.md', bytes: u8('---\ntitle: Hello\nauthor: X\n---\n\nBody words') });
  assert.equal(r.type, 'text');
  assert.ok(r.text.startsWith('---'));
  assert.ok(r.text.includes('title: Hello'));
  assert.ok(r.text.includes('Body words'));
});

test('plain text: entities are not decoded outside the formats that decode them', async () => {
  const r = await extractCore({ name: 'a.txt', bytes: u8('fish &amp; chips') });
  assert.equal(r.text, 'fish &amp; chips');
});

// ---------------------------------------------------------- 9. Empty and whitespace-only (kills: the
// empty check removed, cleanText trimming removed, JSON scalar fallbacks treated as empty)

test('empty: an empty file and a whitespace-only file both fail with the empty message', async () => {
  const msg = "We couldn't find any text in that file. Paste the text or save it as PDF or a doc.";
  await rejects(extractCore({ name: 'e.txt', bytes: new Uint8Array() }), 'empty', msg);
  await rejects(extractCore({ name: 'w.txt', bytes: u8(' \t\n  \n') }), 'empty', msg);
  await rejects(extractCore({ name: 'w.html', bytes: u8('<p>   </p>') }), 'empty', msg);
  await rejects(extractCore({ name: 'w.rtf', bytes: u8('{\\rtf1}') }), 'empty', msg);
});

// ---------------------------------------------------------- 10. xmlText (kills: tags replaced with an
// empty string instead of a space, the CDATA placeholder restore removed, the entity set widened)

test('xmlText: every tag becomes exactly one space', () => {
  assert.equal(xmlText('<r><a>x</a><b>y</b></r>'), '  x  y  ');
  assert.equal(xmlText('<r><!-- c --><?pi x?>ok</r>'), ' ok ');
  assert.equal(xmlText('<!DOCTYPE note><r>ok</r>'), ' ok ');
});

test('xmlText: CDATA content survives with its angle brackets, and only the five entities decode', () => {
  assert.equal(xmlText('<r><![CDATA[a<b & c]]></r>'), ' a<b & c ');
  assert.equal(xmlText('<r>&copy; &amp;</r>'), ' &copy; & ');
});

// ---------------------------------------------------------- 11. docxText and odtText (kills: the walk
// taken out of document order, the space-repeat cap raised, wanted-file selection widened)

test('docxText: paragraphs, breaks and tabs land in document order', () => {
  const xml = para(wt('one') + '<w:br/>' + wt('two')) + para(wt('three'));
  assert.equal(docxText(docxWith(xml)), 'one\ntwo\nthree\n');
  assert.equal(docxText(docxWith(para(wt('a') + '<w:tab/>' + wt('b')))), 'a\tb\n');
  assert.equal(docxText(docxWith(para('<w:t xml:space="preserve">a &amp; b</w:t>'))), 'a & b\n');
});

test('docxText: a docx with no document.xml is a parse failure, and entry limits count the whole archive', () => {
  const noDoc = zipSync({ 'word/styles.xml': u8('<x/>') });
  assert.throws(() => docxText(noDoc), (e) => e instanceof ExtractError && e.code === 'parse' && e.message === 'That document has no text we can find.');
  const fat = docxWith(para(wt('hi')), { 'a.txt': u8('x'), 'b.txt': u8('x'), 'c.txt': u8('x') });
  assert.throws(() => docxText(fat, { maxEntries: 3, maxBytes: 1024 * 1024 }), (e) => e.code === 'zip_bomb');
  assert.equal(docxText(fat, { maxEntries: 4, maxBytes: 1024 * 1024 }), 'hi\n');
});

test('docx through the dispatcher: the stored text is the cleaned text', async () => {
  const r = await extractCore({ name: 'a.docx', bytes: docxWith(para(wt('hello docx'))) });
  assert.deepEqual(r, { type: 'text', text: 'hello docx' });
});

test('odtText: repeated spaces are capped at 50, headings and paragraphs end lines, entities decode', () => {
  // The fixture is a real ODT shape: a zip holding content.xml. Bare content.xml bytes are not an ODT
  // and the parser answers parse, which the last assertion pins.
  const content = '<office:text><text:p>a<text:s text:c="3"/>b</text:p><text:h>head</text:h></office:text>';
  assert.equal(odtText(odtWith(content)), 'a   b\nhead\n');
  assert.equal(odtText(odtWith('<text:p>x<text:s text:c="200"/>y</text:p>')), `x${' '.repeat(50)}y\n`);
  assert.equal(odtText(odtWith('<text:p>x<text:s/>y</text:p>')), 'x y\n');
  assert.equal(odtText(odtWith('<text:p>a &amp; b</text:p>')), 'a & b\n');
  assert.throws(() => odtText(u8(content)), (e) => e instanceof ExtractError && e.code === 'parse');
});

// ---------------------------------------------------------- 12. readZip and the zip branch (kills:
// the entry counter moved after the want check, the declared size sum removed, the byte total made
// per-entry instead of cumulative, the conversations.json path pattern loosened or tightened)

test('readZip: exactly the entry limit is allowed, one more is a bomb', () => {
  const three = zipSync({ 'a.txt': u8('1'), 'b.txt': u8('2'), 'c.txt': u8('3') });
  assert.equal(readZip(three, () => true, { maxEntries: 3, maxBytes: 1024 }).size, 3);
  const four = zipSync({ 'a.txt': u8('1'), 'b.txt': u8('2'), 'c.txt': u8('3'), 'd.txt': u8('4') });
  assert.throws(() => readZip(four, () => true, { maxEntries: 3, maxBytes: 1024 }), (e) => e.code === 'zip_bomb');
});

test('readZip: inflated bytes are counted cumulatively across wanted entries', () => {
  const bytes = zipSync({ 'a.txt': u8('a'.repeat(600)), 'b.txt': u8('b'.repeat(600)) });
  assert.throws(() => readZip(bytes, () => true, { maxEntries: 10, maxBytes: 1000 }), (e) => e.code === 'zip_bomb');
  const ok = readZip(bytes, () => true, { maxEntries: 10, maxBytes: 1200 });
  assert.equal(ok.get('a.txt').length, 600);
  assert.equal(ok.get('b.txt').length, 600);
});

test('readZip: entries nobody wants still count toward the declared size, and only wanted entries come back', () => {
  const bytes = zipSync({ 'big.bin': u8('a'.repeat(2000)), 'want.txt': u8('small') });
  assert.throws(() => readZip(bytes, (n) => n === 'want.txt', { maxEntries: 10, maxBytes: 1000 }), (e) => e.code === 'zip_bomb', 'the declared size of an unwanted entry still counts');
  const ok = readZip(bytes, (n) => n === 'want.txt', { maxEntries: 10, maxBytes: 5000 });
  assert.deepEqual([...ok.keys()], ['want.txt']);
  assert.equal(new TextDecoder().decode(ok.get('want.txt')), 'small');
});

test('isZip: more than four bytes, PK, and a third byte of 3 or 5; the fourth byte is not checked', () => {
  // The real rule in lib/extract-core.mjs: length > 4, bytes 0 and 1 are P and K, byte 2 is 3 or 5.
  // Byte 3 is never read, so PK 3 3 sniffs as a zip; the archive reader downstream is what rejects it.
  assert.equal(isZip(new Uint8Array([0x50, 0x4b, 3, 4])), false, 'four bytes is not enough');
  assert.equal(isZip(cat(new Uint8Array([0x50, 0x4b, 3, 4]), 'x')), true);
  assert.equal(isZip(cat(new Uint8Array([0x50, 0x4b, 5, 6]), 'x')), true, 'an empty archive end record counts');
  assert.equal(isZip(cat(new Uint8Array([0x50, 0x4b, 3, 3]), 'x')), true, 'the fourth byte is not checked');
  assert.equal(isZip(cat(new Uint8Array([0x50, 0x4b, 4, 4]), 'x')), false, 'a third byte of 4 is not a zip start');
  assert.equal(isZip(cat(new Uint8Array([0x50, 0x4b, 7, 8]), 'x')), false, 'a spanned archive start does not count');
  assert.equal(isZip(cat(new Uint8Array([0x50, 0x4c, 3, 4]), 'x')), false, 'the second byte must be K');
});

test('zip branch: a zip with no readable conversations is unsupported, wherever the bytes hide', async () => {
  const msg = "We can't read .zip files yet. Paste the text or save it as PDF or a doc.";
  assert.equal(unsupported('zip'), msg);
  await rejects(extractCore({ name: 'a.zip', bytes: zipSync({ 'readme.txt': u8('hi') }) }), 'unsupported', msg);
  await rejects(extractCore({ name: 'a.bin', bytes: zipSync({ 'readme.txt': u8('hi') }) }), 'unsupported', msg);
  await rejects(extractCore({ name: 'a.zip', bytes: zipSync({ 'conversations.json': u8('{oops') }) }), 'unsupported', msg);
});

test('zip branch: conversations.json is found in a subfolder, and a docx-shaped zip stays on the docx path', async () => {
  const nested = zipSync({ 'folder/conversations.json': u8(JSON.stringify([claudeConv('u1', 'Nested', ['hi there'])])) });
  const r = await extractCore({ name: 'export.zip', bytes: nested });
  assert.equal(r.type, 'chat');
  assert.equal(r.conversations.length, 1);
  assert.equal(r.conversations[0].title, 'Nested');
  const docxFirst = zipSync({ 'conversations.json': u8(JSON.stringify([claudeConv('u1', 'T', ['hi'])])) });
  await rejects(extractCore({ name: 'a.docx', bytes: docxFirst }), 'parse');
});

// ---------------------------------------------------------- 13. rtfText (kills: the skip-group state
// not restored on group close, the uc fallback count ignored, the CP1252 table dropped)

test('rtfText: a file that does not start as RTF is a parse failure', () => {
  assert.throws(() => rtfText('plain words'), (e) => e instanceof ExtractError && e.code === 'parse');
  assert.equal(rtfText('  {\\rtf1 hi}'), '  hi', 'leading space is tolerated by the header check and kept as text');
});

test('rtfText: paragraphs become newlines and skip groups end at the closing brace', () => {
  assert.equal(rtfText('{\\rtf1\\ansi hello\\par world}'), 'hello\nworld');
  assert.equal(rtfText('{\\rtf1 {\\fonttbl secret}shown}'), 'shown');
  assert.equal(rtfText('{\\rtf1 {\\*\\custom hidden}shown}'), 'shown');
});

test('rtfText: unicode escapes eat their fallback characters, and hex bytes read as Windows-1252', () => {
  assert.equal(rtfText('{\\rtf1 \\u65x}'), 'A');
  assert.equal(rtfText('{\\rtf1 \\uc2\\u65xy}'), 'A');
  assert.equal(rtfText("{\\rtf1 caf\\'e9}"), 'café');
  assert.equal(rtfText("{\\rtf1 a\\'97b}"), 'a\u2014b');
});

// ---------------------------------------------------------- 14. chatExport (kills: the ref pattern
// loosened, the title cap changed, the conversation cap made exclusive, the role filter dropped)

test('chatExport: refs are sanitized, deduplicated, and capped at 64 characters', () => {
  assert.equal(chatExport([claudeConv('has spaces!', 'T', ['hi'])])[0].ref, 'c1');
  const dup = chatExport([claudeConv('dup', 'A', ['x']), claudeConv('dup', 'B', ['y'])]);
  assert.deepEqual(dup.map((c) => c.ref), ['dup', 'c2']);
  assert.equal(chatExport([claudeConv('a'.repeat(64), 'T', ['hi'])])[0].ref, 'a'.repeat(64));
  assert.equal(chatExport([claudeConv('a'.repeat(65), 'T', ['hi'])])[0].ref, 'c1');
});

test('chatExport: titles are cleaned, capped at 120, and defaulted when empty', () => {
  assert.equal(chatExport([claudeConv('u1', 'a'.repeat(121), ['hi'])])[0].title.length, 120);
  assert.equal(chatExport([claudeConv('u1', '', ['hi'])])[0].title, 'Conversation 1');
  const conv = chatExport([claudeConv('u1', 'T', ['hi'])])[0];
  assert.equal(conv.text, 'T\n\nMe: hi');
  assert.equal(conv.messages, 1);
  assert.equal(conv.provider, 'Claude');
  assert.equal(conv.bytes, Buffer.byteLength(conv.text));
  const accents = chatExport([claudeConv('u1', 'Café', ['héllo'])])[0];
  assert.ok(accents.bytes > accents.text.length, 'the byte count is bytes, not characters');
});

// SUSPECTED: the title cap slices by UTF-16 code units, so a title whose 120th unit falls inside an
// astral character ships with a lone surrogate half where the emoji was. The study and import screens
// would render that as a replacement glyph in the conversation title.
test('chatExport: the title cap can split a surrogate pair (SUSPECTED)', () => {
  const title = chatExport([claudeConv('u1', `${'a'.repeat(119)}\uD83D\uDE00zzz`, ['hi'])])[0].title;
  assert.equal(title.length, 120);
  const last = title.charCodeAt(119);
  assert.ok(last >= 0xd800 && last <= 0xdbff, 'the title ends on a lone high surrogate');
});

test('chatExport: the ChatGPT chain follows current_node, drops other roles and branches', () => {
  const conv = {
    id: 'cg1', title: 'T', current_node: 'n4',
    mapping: {
      n1: { id: 'n1', parent: null, children: ['n2'], message: null },
      n2: { id: 'n2', parent: 'n1', children: ['n3'], message: { author: { role: 'system' }, content: { parts: ['sys words'] } } },
      n3: { id: 'n3', parent: 'n2', children: ['n4', 'n5'], message: { author: { role: 'user' }, content: { parts: ['hello'] } } },
      n4: { id: 'n4', parent: 'n3', children: [], message: { author: { role: 'assistant' }, content: { parts: ['reply'] } } },
      n5: { id: 'n5', parent: 'n3', children: [], message: { author: { role: 'assistant' }, content: { parts: ['branch words'] } } },
    },
  };
  const [out] = chatExport([conv]);
  assert.equal(out.provider, 'ChatGPT');
  assert.equal(out.messages, 2);
  assert.equal(out.text, 'T\n\nMe: hello\n\nChatGPT: reply');
});

test('chatExport: non-string parts are filtered, the text fallback is used, and a parent cycle terminates', () => {
  const parts = {
    id: 'cg2', title: 'T', current_node: 'n2',
    mapping: {
      n1: { id: 'n1', parent: null, children: ['n2'], message: { author: { role: 'user' }, content: { parts: ['kept', { type: 'image' }, 42] } } },
      n2: { id: 'n2', parent: 'n1', children: [], message: { author: { role: 'assistant' }, content: { text: 'fallback words' } } },
    },
  };
  const [a] = chatExport([parts]);
  assert.equal(a.text, 'T\n\nMe: kept\n\nChatGPT: fallback words');
  const cyclic = {
    id: 'cg3', title: 'T', current_node: 'a',
    mapping: {
      a: { id: 'a', parent: 'b', children: [], message: { author: { role: 'user' }, content: { parts: ['one'] } } },
      b: { id: 'b', parent: 'a', children: [], message: { author: { role: 'assistant' }, content: { parts: ['two'] } } },
    },
  };
  const [b] = chatExport([cyclic]);
  assert.equal(b.messages, 2, 'each node is visited once even when the parents form a cycle');
});

test('chatExport: without a current node the first-child chain from the root is used', () => {
  const conv = {
    id: 'cg4', title: 'T',
    mapping: {
      r: { id: 'r', parent: null, children: ['x'], message: null },
      x: { id: 'x', parent: 'r', children: ['y'], message: { author: { role: 'user' }, content: { parts: ['one'] } } },
      y: { id: 'y', parent: 'x', children: [], message: { author: { role: 'assistant' }, content: { parts: ['two'] } } },
    },
  };
  const [out] = chatExport([conv]);
  assert.equal(out.text, 'T\n\nMe: one\n\nChatGPT: two');
});

test('chatExport: Claude content parts keep only text, empty messages drop, empty conversations stay', () => {
  const [out] = chatExport([{ uuid: 'u9', name: 'T', chat_messages: [
    { sender: 'assistant', content: [{ type: 'text', text: 'kept' }, { type: 'image', source: {} }] },
    { sender: 'human', text: '   ' },
    { sender: 'tool', text: 'not a role' },
  ] }]);
  assert.equal(out.messages, 1);
  assert.equal(out.text, 'T\n\nClaude: kept');
  const [empty] = chatExport([claudeConv('u2', 'Only Title', [])]);
  assert.equal(empty.messages, 0);
  assert.equal(empty.text, 'Only Title');
});

test('chatExport: mixed shapes are not a chat export, and the conversation cap is inclusive', () => {
  const cg = { id: 'x', title: 'T', mapping: {} };
  const cl = claudeConv('u1', 'T', ['hi']);
  assert.equal(chatExport([cg, cl]), null);
  assert.equal(chatExport([]), null);
  assert.equal(chatExport(null), null);
  assert.equal(chatExport('a string'), null);
  assert.equal(chatExport(cl).length, 1, 'a single conversation object is a one-item export');
  const three = [claudeConv('a', 'A', ['1']), claudeConv('b', 'B', ['2']), claudeConv('c', 'C', ['3'])];
  assert.equal(chatExport(three, { maxConversations: 2 }).length, 2);
  assert.equal(chatExport(three, { maxConversations: 3 }).length, 3);
});

// ---------------------------------------------------------- 15. The worker boundary (extractFile).
// The 1 ms timeout is already covered in test/imports.test.mjs. What is pinned here is what crosses
// the boundary: success shapes, ExtractError codes arriving unchanged, and the limits the parent
// chooses to pass into workerData. There is no input-reachable seam that makes a worker die mid-parse
// (its exit handler answers code 'parse'), so no crash test is written; a partial-output case would
// need a seam the code does not expose.

test('worker: a plain file round-trips with its result shape intact', async () => {
  assert.deepEqual(await extractFile({ name: 'a.txt', bytes: u8('hello worker') }), { ok: true, type: 'text', text: 'hello worker' });
});

test('worker: error codes cross the boundary unchanged', async () => {
  assert.deepEqual(await extractFile({ name: 'a.xyz', bytes: new Uint8Array([1, 0, 2]) }), { ok: false, code: 'unsupported', message: "We can't read .xyz files yet. Paste the text or save it as PDF or a doc." });
  const empty = await extractFile({ name: 'e.txt', bytes: new Uint8Array() });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'empty');
});

test('worker: a zip bomb inside the worker answers zip_bomb, not a crash', async () => {
  const limits = { zipMaxEntries: 1000, zipMaxUncompressedBytes: 1024, parseTimeoutMs: 15_000, parseMemoryMb: 256, maxConversations: 500 };
  const r = await extractFile({ name: 'a.docx', bytes: docxWith(para(wt('a'.repeat(2048)))) }, limits);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'zip_bomb');
});

test('worker: maxConversations reaches the worker and caps the conversations that come back', async () => {
  const limits = { zipMaxEntries: 1000, zipMaxUncompressedBytes: 50 * 1024 * 1024, parseTimeoutMs: 15_000, parseMemoryMb: 256, maxConversations: 2 };
  const three = [claudeConv('a', 'A', ['1']), claudeConv('b', 'B', ['2']), claudeConv('c', 'C', ['3'])];
  const r = await extractFile({ name: 'c.json', bytes: u8(JSON.stringify(three)) }, limits);
  assert.equal(r.ok, true);
  assert.equal(r.type, 'chat');
  assert.equal(r.conversations.length, 2);
});
