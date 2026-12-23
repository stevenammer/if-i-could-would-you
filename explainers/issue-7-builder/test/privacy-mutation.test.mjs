// Mutation tests for the privacy screen (lib/privacy.mjs). The screen is a thin wrapper over the vendored
// detectors in lib/vendor/sss-privacy-formats.js; the claim list tested here is that module's own header
// (card numbers with Luhn, SSN-like, phone, email, street address, keys and tokens, IBAN and routing
// numbers, dates of birth) plus CONTRACT.md's row for lib/privacy.mjs (screenText returns
// { ok, findings: [{ kind, start, end }] }). Layer 2 judgment categories (credentials described in words,
// company confidential and the rest of JUDGMENT_CATEGORIES) were NOT vendored and are out of scope here.
//
// What the screen does on a hit, as far as this module defines it: screenText reports (ok false plus
// findings with positions); it blocks nothing itself. The caller in lib/app.mjs (privacyCheck) turns any
// kind into a 400 private_info refusal. This module defines no severity levels, so no test here invents
// any; the pins are the ok flag, the kinds, the spans, and screenValue's first kind walk.
//
// Import audit: screenText and screenValue are the only exports of ../lib/privacy.mjs (verified against
// the file at commit 3e40402). Everything else is node:test and node:assert. Helpers (kinds, has, clean)
// are defined in this file. Five tests are regressions for the supplemental pass in lib/privacy.mjs
// (round 10): shapes in claimed categories that the vendored separators and case rules missed, a card
// split across a line break, a card with dot separators, an unlabeled SSN with space separators, an
// email spelled with the word at, and a lowercase street address. Each pins the span too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenText, screenValue } from '../lib/privacy.mjs';

const kinds = (text) => screenText(text).findings.map((f) => f.kind);
const has = (text, kind) => kinds(text).includes(kind);
const clean = (text) => screenText(text).ok;

// ------------------------------------------------------------------ cards: length window and Luhn

test('card: a 13 digit Luhn valid number is flagged (the bottom of the length window)', () => {
  assert.equal(has('card is 4222222222222', 'card'), true);
});

test('card: a 12 digit Luhn valid number passes (one under the window)', () => {
  assert.equal(clean('card is 411111111117'), true);
});

test('card: a 19 digit Luhn valid number is flagged (the top of the window)', () => {
  assert.equal(has('card is 4111111111111111110', 'card'), true);
});

test('card: a 20 digit run is not flagged as a card (one over the window, no partial match inside it)', () => {
  assert.equal(has('number 41111111111111111110', 'card'), false);
});

test('card: one digit off a valid number fails Luhn and passes', () => {
  assert.equal(clean('pay with 4111-1111-1111-1112'), true);
});

test('card: a long order number that fails Luhn passes', () => {
  assert.equal(clean('order 1234567890123456 ships Friday'), true);
});

test('card: mixed space and dash separators are flagged, and a 15 digit Amex shape is flagged', () => {
  assert.equal(has('pay with 4111-1111 1111-1111', 'card'), true);
  assert.equal(has('amex 378282246310005', 'card'), true);
});

test('card: a card number split across a line break is flagged, and the span covers the break', () => {
  // Regression: the vendored separator class is space and dash only. The wrapper pass in lib/privacy.mjs
  // accepts line breaks and dots as separators, under the same Luhn gate.
  const text = 'pay with 4111 1111\n1111 1111';
  const f = screenText(text).findings.find((x) => x.kind === 'card');
  assert.ok(f, text);
  assert.equal(text.slice(f.start, f.end), '4111 1111\n1111 1111');
});

test('card: a card number with dot separators is flagged, and the span covers the dots', () => {
  const text = 'pay with 4111.1111.1111.1111';
  const f = screenText(text).findings.find((x) => x.kind === 'card');
  assert.ok(f, text);
  assert.equal(text.slice(f.start, f.end), '4111.1111.1111.1111');
});

// ------------------------------------------------------------------ SSN: the invalid ranges and the label

test('ssn: areas 000, 666 and 9xx are not flagged', () => {
  for (const t of ['000-05-1120', '666-05-1120', '900-05-1120']) assert.equal(has(t, 'ssn'), false, t);
});

test('ssn: group 00 and serial 0000 are not flagged', () => {
  assert.equal(has('078-00-1120', 'ssn'), false);
  assert.equal(has('078-05-0000', 'ssn'), false);
});

test('ssn: one digit short is not flagged', () => {
  assert.equal(clean('mine is 078-05-112'), true);
});

test('ssn: a labeled SSN with spaces is flagged, and the span covers only the digits', () => {
  const text = 'ssn: 078 05 1120';
  const r = screenText(text);
  assert.equal(r.ok, false);
  const f = r.findings.find((x) => x.kind === 'ssn');
  assert.ok(f, JSON.stringify(r.findings));
  assert.equal(text.slice(f.start, f.end), '078 05 1120');
});

test('ssn: an unlabeled SSN with spaces is flagged, and the span covers only the digits', () => {
  // Regression: the vendored labeled pattern accepts space separators; the unlabeled one demands
  // dashes. The wrapper pass covers the unlabeled space form with the same invalid ranges.
  const text = 'it is 078 05 1120';
  const f = screenText(text).findings.find((x) => x.kind === 'ssn');
  assert.ok(f, text);
  assert.equal(text.slice(f.start, f.end), '078 05 1120');
});

// ------------------------------------------------------------------ email: fictional carve-outs and the TLD floor

test('email: a plain address is flagged and the span is the address', () => {
  const text = 'write to maya.rivera@' + 'gmail.com please';
  const f = screenText(text).findings.find((x) => x.kind === 'email');
  assert.ok(f, text);
  assert.equal(text.slice(f.start, f.end), 'maya.rivera@' + 'gmail.com');
});

test('email: reserved fictional domains pass, including subdomains of them', () => {
  for (const t of ['maya@example.com', 'maya@mail.' + 'example.org', 'maya@foo.' + 'test', 'maya@x.' + 'invalid']) assert.equal(clean(t), true, t);
});

test('email: the fictional carve-out does not stretch to a real domain riding under example.com', () => {
  assert.equal(has('maya@example.com.' + 'evil.com', 'email'), true);
});

test('email: a one letter top level domain is not flagged', () => {
  assert.equal(clean('write to maya@site.' + 'c'), true);
});

test('email: an address written with the word at is flagged, and the span is the spelled out address', () => {
  // Regression: readers paste this form constantly, and it is the same address spelled the way people
  // spell it when they do not want it harvested. The wrapper pass flags it, with the fictional domain
  // carve-out applied, and the span starts at the local part, not at an earlier word in the sentence.
  const text = 'reach me at maya.rivera at gmail.com';
  const f = screenText(text).findings.find((x) => x.kind === 'email');
  assert.ok(f, text);
  assert.equal(text.slice(f.start, f.end), 'maya.rivera at gmail.com');
  assert.equal(clean('write to maya at example.com please'), true);
});

// ------------------------------------------------------------------ phone: formats, the 555 carve-out, the edges

test('phone: parentheses, dot and plus one formats are all flagged', () => {
  for (const t of ['call (212) 867-' + '5309', 'call 212.867.' + '5309', 'call +1 212-867-' + '5309', 'call 212 867 ' + '5309']) assert.equal(has(t, 'phone'), true, t);
});

test('phone: the fictional 555 01xx block passes, and 555 02xx is flagged (the carve-out is that narrow)', () => {
  assert.equal(clean('call 212-555-' + '0147'), true);
  assert.equal(has('call 212-555-' + '0247', 'phone'), true);
});

test('phone: a seven digit local number passes, and an extra trailing digit defeats the match', () => {
  assert.equal(clean('call 867-5309'), true);
  assert.equal(has('call 212-867-' + '53099', 'phone'), false);
});

test('phone: an international number with a plus is flagged', () => {
  assert.equal(has('call +44 20 7946 0958', 'phone'), true);
});

// ------------------------------------------------------------------ street address

test('address: a street address and a PO Box are flagged', () => {
  assert.equal(has('send it to 1204 Main Street', 'address'), true);
  assert.equal(has('P.O. Box 1234', 'address'), true);
});

test('address: a number and a street name with no suffix word passes (the suffix is required)', () => {
  assert.equal(clean('meet at 1204 Main at noon'), true);
});

test('address: a lowercase street address is flagged, and the span is the address', () => {
  // Regression: the vendored street name must start with a capital and its suffix list is case
  // sensitive. The wrapper pass matches the same shape in any case, with a stopword guard so prose
  // like "5 people on my street" stays clean.
  const text = 'send it to 1204 main street';
  const f = screenText(text).findings.find((x) => x.kind === 'address');
  assert.ok(f, text);
  assert.equal(text.slice(f.start, f.end), '1204 main street');
  assert.equal(clean('there are 5 people on my street'), true);
  assert.equal(clean('I have 2 cats on my way home'), true);
});

// ------------------------------------------------------------------ keys and passwords: thresholds and the guard

test('key: an sk token at exactly 20 trailing characters is flagged, at 19 it passes', () => {
  assert.equal(has(`key sk-${'a1'.repeat(10)}`, 'key'), true);
  assert.equal(clean(`key sk-${'a1'.repeat(9)}a`), true);
});

test('key: an AKIA key one character short of the 16 character tail passes', () => {
  assert.equal(clean(`id AKIA${'IOSFODNN7EXAMPL'}`), true);
});

test('key: a Bearer token at 20 characters is flagged with the span on the token, at 19 it passes', () => {
  const text = `Authorization: Bearer ${'x'.repeat(20)}`;
  const f = screenText(text).findings.find((x) => x.kind === 'key');
  assert.ok(f, text);
  assert.equal(text.slice(f.start, f.end), 'x'.repeat(20));
  assert.equal(clean(`Authorization: Bearer ${'x'.repeat(19)}`), true);
});

test('key: a JWT shape and a private key header are flagged', () => {
  assert.equal(has(`t eyJ${'a'.repeat(10)}.${'b'.repeat(10)}.${'c'.repeat(10)}`, 'key'), true);
  assert.equal(has('-----BEGIN RSA ' + 'PRIVATE KEY-----', 'key'), true);
});

test('key: a labeled password with a digit in the value is flagged, and the span is the value only', () => {
  const text = 'my password is hunter2, do not share';
  const f = screenText(text).findings.find((x) => x.kind === 'key');
  assert.ok(f, text);
  assert.equal(text.slice(f.start, f.end), 'hunter2');
  assert.equal(has('pwd: abc123', 'key'), true);
});

test('key: a labeled password value at exactly 6 characters is flagged, at 5 it passes', () => {
  assert.equal(has('password is abc123', 'key'), true);
  assert.equal(clean('password is ab123'), true);
});

test('key: the labeled value guard lets plain words through (the false positive side of the label rule)', () => {
  assert.equal(clean('the password is priceless'), true);
  assert.equal(clean('I forgot my password again'), true);
  assert.equal(clean('the secret ingredient is love'), true);
});

test('key: a 32 character mixed token is flagged, 31 characters passes, all lowercase passes', () => {
  assert.equal(has('t Xk9mQ2wZ8vN4bR7tY3pL6sD1fG5hJ0aS', 'key'), true);
  assert.equal(clean('t Xk9mQ2wZ8vN4bR7tY3pL6sD1fG5hJ0a'), true);
  assert.equal(clean('t abcdefghijklmnopqrstuvwxyzabc123'), true);
});

// ------------------------------------------------------------------ bank: IBAN, routing, account labels

test('bank: a valid IBAN with spaces is flagged, one digit changed fails the check digits and passes', () => {
  assert.equal(has('iban GB29 NWBK 6016 1331 9268 19', 'bank'), true);
  assert.equal(clean('iban GB29 NWBK 6016 1331 9268 18'), true);
});

test('bank: a labeled routing number with a good ABA checksum is flagged on the digits, a bad checksum passes', () => {
  const text = 'routing number 021000021';
  const f = screenText(text).findings.find((x) => x.kind === 'bank');
  assert.ok(f, text);
  assert.equal(text.slice(f.start, f.end), '021000021');
  assert.equal(clean('routing number 021000022'), true);
});

test('bank: a labeled account number at 6 digits is flagged, at 5 it is not, at 17 flagged, at 18 not', () => {
  assert.equal(has('account number 123456', 'bank'), true);
  assert.equal(has('account number 12345', 'bank'), false);
  assert.equal(has('account number 12345678901234567', 'bank'), true);
  assert.equal(has('account number 123456789012345678', 'bank'), false);
});

// ------------------------------------------------------------------ date of birth: the birth word does the work

test('dob: a date next to a birth word is flagged, the same date bare passes', () => {
  assert.equal(has('born on May 4, 1990 in Ohio', 'dob'), true);
  assert.equal(has('birthday: 1990-05-04', 'dob'), true);
  assert.equal(clean('we met on May 4, 1990 at a fair'), true);
});

test('dob: a birth word more than a screenful of characters before the date does not flag it', () => {
  assert.equal(clean('birthday, and after a very long happy year full of cake and songs, 1990-05-04'), true);
});

test('dob: a date followed by the letters dob is flagged', () => {
  assert.equal(has('1990-05-04 dob', 'dob'), true);
});

// ------------------------------------------------------------------ the module contract itself

test('contract: empty and non string input passes with no findings', () => {
  for (const v of ['', 42, null, undefined, {}, []]) assert.deepEqual(screenText(v), { ok: true, findings: [] }, String(v));
});

test('contract: findings come back sorted by position, and overlapping detectors report a span once', () => {
  const text = 'mail maya.rivera@' + 'gmail.com then pay 4111 1111 1111 1111';
  const r = screenText(text);
  assert.deepEqual(r.findings.map((f) => f.kind), ['email', 'card']);
  const dup = screenText('token is Xk9mQ2wZ8vN4bR7tY3pL6sD1fG5hJ0aS');
  assert.equal(dup.findings.length, 1, JSON.stringify(dup.findings));
});

test('contract: screenValue finds a kind inside an array, ignores non string leaves, and screens a bare string', () => {
  assert.equal(screenValue(['fine', ['call 212-867-' + '5309']]), 'phone');
  assert.equal(screenValue({ n: 42, when: null, ok: true }), null);
  assert.equal(screenValue('ssn 078-05-1120'), 'ssn');
  assert.equal(screenValue('nothing here'), null);
});

test('contract: an ordinary URL and ordinary prose pass', () => {
  assert.equal(clean('see https://mysite.com/photos/2024 and enjoy'), true);
  assert.equal(clean('the token economy talk is at 3:45 in Room 1204'), true);
});
