// The real-provider adapters, offline: injected converse/fetch stand-ins. No network, no keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bedrockProvider } from '../lib/providers/bedrock.mjs';
import { vertexProvider } from '../lib/providers/vertex.mjs';
import { toConverse, fromConverse } from '../lib/vendor/sss-bedrock.js';
import { ladderFor, MODELS } from '../lib/providers/index.mjs';

const env = { AWS_ACCESS_KEY_ID: 'AKIATEST', AWS_SECRET_ACCESS_KEY: 'secret', AWS_REGION: 'us-east-1' };
const req = { call: 'build', model: 'm', system: 'sys', user: 'hi', maxOutputTokens: 100, timeoutMs: 1000 };

test('vendored Converse mapping: system split out, stop reasons and usage', () => {
  const body = toConverse({ messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }], max_tokens: 9 });
  assert.deepEqual(body.system, [{ text: 'S' }]);
  assert.deepEqual(body.messages, [{ role: 'user', content: [{ text: 'U' }] }]);
  assert.equal(body.inferenceConfig.maxTokens, 9);
  const out = fromConverse({ output: { message: { content: [{ text: 'x' }] } }, stopReason: 'max_tokens', usage: { inputTokens: 3, outputTokens: 4 } }, 'm');
  assert.equal(out.finish_reason, 'length'); assert.equal(out.usage.prompt_tokens, 3);
});

test('bedrock: ok, usage mapped to Gemini names, JSON parsed', async () => {
  const converse = { chat: async () => ({ id: 'r1', choices: [{ message: { content: 'pre {"verdict":"allowed"} post' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 7 } }) };
  const r = await bedrockProvider({ env, converse }).call({ ...req, json: true });
  assert.equal(r.kind, 'ok'); assert.deepEqual(r.json, { verdict: 'allowed' });
  assert.deepEqual(r.usage, { promptTokenCount: 5, candidatesTokenCount: 7, thoughtsTokenCount: 0 });
});

test('bedrock: length is max_tokens, empty is block_output, HTTP errors keep status, no creds is 403 unsent', async () => {
  const p = (out) => bedrockProvider({ env, converse: { chat: async () => out } });
  assert.equal((await p({ choices: [{ message: { content: 'x' }, finish_reason: 'length' }] }).call(req)).kind, 'max_tokens');
  assert.equal((await p({ choices: [{ message: { content: '' }, finish_reason: 'stop' }] }).call(req)).kind, 'block_output');
  const failing = bedrockProvider({ env, converse: { chat: async () => { throw new Error('provider HTTP 429: ThrottlingException'); } } });
  await assert.rejects(failing.call(req), (e) => e.status === 429 && /Throttling/.test(e.message));
  await assert.rejects(bedrockProvider({ env: {} }).call(req), (e) => e.status === 403 && e.sent === false);
});

const vertexWith = (status, data) => vertexProvider({ apiKey: 'k', fetchImpl: async (url, init) => {
  vertexWith.last = { url, body: JSON.parse(init.body), headers: init.headers };
  return new Response(JSON.stringify(data), { status, headers: { 'x-request-id': 'q' } });
} });

test('vertex: global endpoint, key header, safety settings, thinking level, no sampling knobs', async () => {
  const r = await vertexWith(200, { candidates: [{ content: { parts: [{ text: 'think', thought: true }, { text: '<html>' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1 } }).call(req);
  assert.equal(r.kind, 'ok'); assert.equal(r.text, '<html>');
  const { url, body, headers } = vertexWith.last;
  assert.match(url, /^https:\/\/aiplatform\.googleapis\.com\/v1\/publishers\/google\/models\/m:generateContent$/);
  assert.equal(headers['x-goog-api-key'], 'k');
  assert.ok(body.safetySettings.every((s) => s.threshold === 'BLOCK_MEDIUM_AND_ABOVE'));
  assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'MEDIUM');
  for (const k of ['temperature', 'topP', 'topK']) assert.equal(k in body.generationConfig, false);
});

test('vertex: block, recitation, max tokens and HTTP errors', async () => {
  assert.equal((await vertexWith(200, { promptFeedback: { blockReason: 'SAFETY' } }).call(req)).kind, 'block_prompt');
  assert.equal((await vertexWith(200, { candidates: [{ finishReason: 'SAFETY' }] }).call(req)).kind, 'block_output');
  assert.equal((await vertexWith(200, { candidates: [{ finishReason: 'RECITATION' }] }).call(req)).kind, 'recitation');
  assert.equal((await vertexWith(200, { candidates: [{ content: { parts: [{ text: 'a' }] }, finishReason: 'MAX_TOKENS' }] }).call(req)).kind, 'max_tokens');
  await assert.rejects(vertexWith(429, { error: { message: 'Resource exhausted' } }).call(req), (e) => e.status === 429);
  await assert.rejects(vertexProvider({ apiKey: '' }).call(req), (e) => e.status === 403 && e.sent === false);
});

test('ladders and model ids', () => {
  assert.deepEqual(ladderFor('build', 'fast').map((r) => r.rung), ['vertex', 'bedrock']);
  assert.deepEqual(ladderFor('build', 'best').map((r) => r.rung), ['bedrock', 'vertex']);
  assert.deepEqual(ladderFor('moderation', 'fast').map((r) => r.rung), ['vertex', 'bedrock']);
  assert.equal(JSON.stringify(MODELS).includes('us.anthropic.claude-sonnet-4-6'), true);
  assert.equal(JSON.stringify(MODELS).includes('gemini-3.8-flash'), true);
  assert.equal(JSON.stringify(MODELS).includes('us.anthropic.claude-haiku-4-5-20251001-v1:0'), true);
});
