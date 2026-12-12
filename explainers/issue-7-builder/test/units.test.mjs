import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'parse5';
import { CAPS, LIMITS, reserveMicros, expectedMicros, usageMicros } from '../lib/caps.mjs';
import { classifyProviderError } from '../lib/errors.mjs';
import { easternDay, isRestDate } from '../lib/eastern.mjs';
import { screenText } from '../lib/privacy.mjs';
import { prepareRawDocument, GIFT_META_CSP } from '../lib/inject.mjs';
import { normalizeSpec, specComplete, specHash, specProblems, httpsUrl } from '../lib/spec.mjs';
import { verifyTurnstile, TEST_SECRETS } from '../lib/turnstile.mjs';

test('caps are the 6.6 table', () => {
  assert.equal(CAPS.total, 100_000_000); assert.equal(CAPS.day, 20_000_000); assert.equal(CAPS.person, 5_000_000);
  assert.equal(CAPS.network, 10_000_000); assert.equal(CAPS.freeRecoveries, 3);
  assert.equal(LIMITS.build.fast.maxOutputTokens, 16_384); assert.equal(LIMITS.build.best.maxOutputTokens, 32_768);
  assert.equal(LIMITS.spec_turn.fast.maxOutputTokens, 4096); assert.equal(LIMITS.moderation.fast.maxOutputTokens, 128);
  assert.equal(LIMITS.fix.fast.maxInputBytes, 96 * 1024); assert.equal(LIMITS.build.fast.maxInputBytes, 24 * 1024);
  assert.equal(LIMITS.spec_turn.fast.timeoutMs, 90_000); assert.equal(LIMITS.build.fast.timeoutMs, 180_000);
});

test('reservation is 2x the output limit at padded prices, plus input', () => {
  assert.equal(reserveMicros({ call: 'build', tier: 'fast', inputBytes: 0 }), 2 * 16_384 * 6);
  assert.equal(reserveMicros({ call: 'build', tier: 'fast', inputBytes: 1000 }), 1000 + 2 * 16_384 * 6);
  assert.ok(reserveMicros({ call: 'build', tier: 'best', inputBytes: 0 }) > reserveMicros({ call: 'build', tier: 'fast', inputBytes: 0 }));
  assert.ok(reserveMicros({ call: 'moderation', tier: 'fast', inputBytes: 0 }) < 5000);
  assert.throws(() => reserveMicros({ call: 'build', tier: 'fast', inputBytes: 25 * 1024 }));
  assert.ok(expectedMicros({ call: 'build', tier: 'fast', inputBytes: 0 }) < reserveMicros({ call: 'build', tier: 'fast', inputBytes: 0 }));
  assert.equal(usageMicros({ promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 5 }, 'flash'), 10 + 60);
});

test('provider error classes', () => {
  assert.equal(classifyProviderError({ status: 429, message: 'Resource exhausted. Please try again later.', provider: 'vertex' }), 'busy');
  assert.equal(classifyProviderError({ status: 429, message: 'Your project has exceeded its spending cap', provider: 'vertex' }), 'rest');
  assert.equal(classifyProviderError({ status: 429, message: 'RESOURCE_EXHAUSTED: billing account credit exhausted', provider: 'vertex' }), 'rest');
  for (const m of ['billing account disabled', 'credit balance is too low', 'spend cap reached']) {
    assert.equal(classifyProviderError({ status: 429, message: m, provider: 'vertex' }), 'rest', m);
  }
  assert.equal(classifyProviderError({ status: 429, message: '', provider: 'bedrock' }), 'busy');
  assert.equal(classifyProviderError({ status: 429, message: 'ThrottlingException: Too many requests', provider: 'bedrock' }), 'busy');
  assert.equal(classifyProviderError({ status: 503, message: 'overloaded', provider: 'vertex' }), 'retry');
  assert.equal(classifyProviderError({ status: 403, message: 'PERMISSION_DENIED', provider: 'vertex' }), 'next_rung');
  assert.equal(classifyProviderError({ status: 403, message: "AccessDeniedException: You don't have access to the model", provider: 'bedrock' }), 'ops_access');
  assert.equal(classifyProviderError({ status: 400, message: 'Request blocked: SAFETY', provider: 'vertex' }), 'blocked');
  assert.equal(classifyProviderError({ status: 500, message: 'internal', provider: 'vertex' }), 'retry');
});

test('a 429 is busy unless it clearly names billing, credit, a spend cap or a free trial', () => {
  for (const m of ['Billing account spend cap exceeded', 'Your free trial credit has been exhausted', 'Quota exhausted for billing account']) {
    assert.equal(classifyProviderError({ status: 429, message: m, provider: 'vertex' }), 'rest', m);
  }
  for (const m of ['Resource has been exhausted (e.g. check quota). Please try again later.', 'Too many requests, slow down',
    'RESOURCE_EXHAUSTED: Resource has been exhausted (e.g. check quota).', 'Quota exceeded for requests per minute', '']) {
    assert.equal(classifyProviderError({ status: 429, message: m, provider: 'vertex' }), 'busy', m);
  }
});

test('Eastern day across midnight and DST', () => {
  assert.equal(easternDay(new Date('2026-12-08T04:59:59Z')), '2026-12-07');
  assert.equal(easternDay(new Date('2026-12-08T05:00:00Z')), '2026-12-08');
  assert.equal(easternDay(new Date('2026-07-01T03:59:59Z')), '2026-06-30');
  assert.equal(isRestDate(new Date('2026-12-29T04:59:00Z')), false);
  assert.equal(isRestDate(new Date('2026-12-29T05:00:00Z')), true);
});

test('privacy screen finds cards, SSNs and key-like strings', () => {
  assert.equal(screenText('Happy birthday Maya').ok, true);
  const card = screenText('my card is 4111 1111 1111 1111');
  assert.equal(card.ok, false); assert.equal(card.findings[0].kind, 'card');
  assert.equal(screenText('ssn 123-45-6789').findings[0].kind, 'ssn');
  assert.equal(screenText('key ' + 'AKIA' + 'ABCDEFGHIJKLMNOP').findings[0].kind, 'key');
  assert.ok(screenText('x 4111 1111 1111 1111 y').findings[0].start === 2);
});

test('prepareRawDocument puts the CSP meta, generator and reporter first in head', () => {
  const raw = prepareRawDocument('<!DOCTYPE html><html><head><title>t</title></head><body><p>x</p></body></html>');
  const doc = parse(raw);
  const head = doc.childNodes.find((n) => n.tagName === 'html').childNodes.find((n) => n.tagName === 'head');
  const tags = head.childNodes.map((n) => n.tagName);
  assert.deepEqual(tags.slice(0, 5), ['meta', 'meta', 'meta', 'meta', 'script']);
  assert.ok(raw.includes(`content="${GIFT_META_CSP}"`));
  assert.ok(raw.includes('name="generator"'));
  assert.ok(raw.includes('parent'));
  assert.ok(raw.indexOf('<title>') > raw.indexOf('<script>'));
});

test('spec completeness and hash', () => {
  const spec = normalizeSpec({ title: 'T', for_whom: 'A', moment: 'M', look: 'L', behaviors: [{ id: 'b1', when: 'w', then: 't' }], words_to_include: [], out_of_scope: [] });
  assert.equal(specComplete(spec), true);
  assert.equal(specComplete({ ...spec, behaviors: [] }), false);
  assert.equal(specComplete({ ...spec, title: '' }), false);
  assert.equal(specHash(spec), specHash(JSON.parse(JSON.stringify(spec))));
  assert.notEqual(specHash(spec), specHash({ ...spec, title: 'U' }));
  // Approval binds the hash, so key insertion order (JSON round trips, DB storage) must not change it.
  assert.equal(specHash({ title: 'T', look: 'L' }), specHash({ look: 'L', title: 'T' }));
  const dup = { ...spec, behaviors: [{ id: 'b1', when: 'w', then: 't' }, { id: 'b1', when: 'w2', then: 't2' }] };
  assert.ok(specProblems(dup).includes('duplicate b1'), 'duplicate behavior ids are incomplete');
  assert.equal(specComplete(dup), false);
  // Prior art: plain https only, at most five, entries without a name dropped.
  assert.equal(httpsUrl('http://example.com/x'), false);
  assert.equal(httpsUrl('https://example.com/x'), true);
  const art = normalizeSpec({ prior_art: [...Array.from({ length: 7 }, (_, i) => ({ name: `n${i}`, url: `https://e.example/${i}` })),
    { name: '', url: 'https://e.example/blank' }, { name: 'http', url: 'http://e.example/' }] });
  assert.equal(art.prior_art.length, 5);
  assert.ok(art.prior_art.every((p) => p.url.startsWith('https://')));
});

test('Turnstile test secrets work offline; a missing token always fails', async () => {
  assert.equal((await verifyTurnstile({ secret: TEST_SECRETS.pass, token: 'x' })).ok, true);
  assert.equal((await verifyTurnstile({ secret: TEST_SECRETS.fail, token: 'x' })).ok, false);
  assert.equal((await verifyTurnstile({ secret: TEST_SECRETS.pass, token: '' })).ok, false);
  assert.equal((await verifyTurnstile({ secret: '', token: 'x' })).ok, false);
});
