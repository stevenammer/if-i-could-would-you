import { test } from 'node:test';
import assert from 'node:assert/strict';
import { looseJson } from '../lib/debrief.mjs';

test('looseJson reads plain, fenced and padded answers', () => {
  assert.deepEqual(looseJson('{"a":1}'), { a: 1 });
  assert.deepEqual(looseJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(looseJson('Here you go:\n{"a":{"b":2}}\nHope that helps.'), { a: { b: 2 } });
  assert.equal(looseJson('no json here'), null);
  assert.equal(looseJson('{"a":'), null);
  assert.equal(looseJson(''), null);
});
