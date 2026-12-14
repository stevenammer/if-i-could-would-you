// Each route charges its burst bucket once per request. A second call in the same handler halves the limit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

test('no route handler charges the same rate bucket twice', () => {
  const lib = new URL('../lib/', import.meta.url);
  const doubles = [];
  for (const file of readdirSync(lib).filter((f) => f.endsWith('.mjs'))) {
    for (const handler of readFileSync(new URL(file, lib), 'utf8').split(/^  on\(/m).slice(1)) {
      const buckets = [...handler.split(/^  \}\);/m)[0].matchAll(/rate\(request, '([^']+)'/g)].map((m) => m[1]);
      if (new Set(buckets).size !== buckets.length) doubles.push(`${file}: ${buckets.join(', ')}`);
    }
  }
  assert.deepEqual(doubles, []);
});
