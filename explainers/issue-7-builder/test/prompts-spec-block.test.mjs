// Guard test for EXPLAINER_PATCH_1: the spec block in the prompt is compact
// JSON and still parses to the same object.
// Intended repo home: test/prompts-spec-block.test.mjs
// specBlock itself isn't exported (it's a const in lib/prompts.mjs), so this
// goes through buildRequest, an existing exported builder that embeds it and
// returns { user }. When landing in the repo, replace the dynamic import and
// the synthetic fallback below with one static line:
//   import { buildRequest } from '../lib/prompts.mjs';
// The fallback exists only so this file runs standalone outside the repo. It
// prints a warning, and a standalone pass doesn't prove anything about the
// real repo code.
import test from 'node:test';
import assert from 'node:assert/strict';

let buildRequest;
try {
  ({ buildRequest } = await import('../lib/prompts.mjs'));
  if (typeof buildRequest !== 'function') {
    throw new Error('lib/prompts.mjs loaded but buildRequest isn\'t a function');
  }
} catch (err) {
  const missingModule = err?.code === 'ERR_MODULE_NOT_FOUND' && String(err.message).includes('/lib/prompts.mjs');
  if (!missingModule) throw err;
  console.warn('WARNING: ../lib/prompts.mjs not found, running against a synthetic copy of the patched logic. This isn\'t a repo run.');
  const tag = (name, value) => `<${name}>\n${String(value ?? '').replace(new RegExp(`</?${name}(?:\\s[^>]*)?>`, 'gi'), '')}\n</${name}>`;
  const specBlock = (spec) => tag('spec', JSON.stringify(spec));
  buildRequest = (spec) => ({ user: `Build this:\n${specBlock(spec)}` });
}

const SPEC = {
  title: 'Garden hide and seek',
  for_whom: 'Alex',
  moment: 'A rainy Saturday afternoon',
  look: 'Soft greens, big rounded buttons, one garden scene',
  behaviors: [
    { id: 'b1', when: 'the page opens', then: 'a chameleon hides somewhere in the garden' },
    { id: 'b2', when: 'Alex taps the chameleon', then: 'it changes color and a counter goes up' },
    { id: 'b3', when: 'Alex taps a leaf', then: 'the leaf wiggles and a hint appears' },
    { id: 'b4', when: 'the counter reaches five', then: 'a banner says well done' },
  ],
  words_to_include: ['You found me', 'Again'],
  out_of_scope: ['scores shared online', 'accounts'],
};

function specBlockInner(user) {
  const match = user.match(/<spec>([\s\S]*?)<\/spec>/);
  assert.ok(match, 'the prompt carries a <spec> block');
  return match[1].trim();
}

test('prompts: the spec block is compact JSON and parses to the same object', () => {
  const inner = specBlockInner(buildRequest(SPEC, {}).user);
  assert.deepEqual(JSON.parse(inner), SPEC, 'compacting doesn\'t change the spec the model reads');
  assert.equal(inner, JSON.stringify(JSON.parse(inner)), 'the block is compact, with no pretty-print indentation');
  assert.ok(!inner.includes('\n'), 'the block is one line');
  assert.ok(
    Buffer.byteLength(inner) < Buffer.byteLength(JSON.stringify(SPEC, null, 2)),
    'the block is smaller than the old two-space pretty print',
  );
});

test('prompts: a small unicode spec stays compact and round-trips', () => {
  const spec = { title: 'Cafe \u2615 for Zoe', behaviors: [], words_to_include: ['Again'] };
  const inner = specBlockInner(buildRequest(spec, {}).user);
  assert.deepEqual(JSON.parse(inner), spec);
  assert.equal(inner, JSON.stringify(JSON.parse(inner)));
});
