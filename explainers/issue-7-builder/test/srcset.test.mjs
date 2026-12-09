// Regression tests for the srcset branch of isAllowedReference in lib/validator.mjs.
// Bug: the branch split the attribute value on commas, and every data: URL contains a comma
// between its header and its payload, so the payload half was checked as its own URL and
// rejected as external_url. The same data: URL in src was always allowed.
// These tests pin the fixed parsing: a candidate URL runs to the next whitespace, its
// descriptor (if any) follows the whitespace, and candidates are comma separated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateGift } from '../lib/validator.mjs';

const page = (body) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>t</title></head><body>${body}</body></html>`;
const ok = (html) => { const r = validateGift(html, {}); assert.equal(r.ok, true, JSON.stringify(r.violations)); return r; };
const bad = (html, rule) => {
  const r = validateGift(html, {});
  assert.equal(r.ok, false, `expected a violation for ${html.slice(0, 120)}`);
  if (rule) assert.ok(r.violations.some((v) => v.rule === rule), `expected rule ${rule}, got ${JSON.stringify(r.violations)}`);
  return r;
};

const DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

test('srcset: a data: URL alone is allowed, like the same URL in src', () => {
  ok(page(`<img alt="" srcset="${DATA}">`));
  ok(page(`<img alt="" src="${DATA}">`));
});

test('srcset: a data: URL with a 1x descriptor is allowed', () => {
  ok(page(`<img alt="" srcset="${DATA} 1x">`));
});

test('srcset: a data: URL with a width descriptor is allowed', () => {
  ok(page(`<img alt="" srcset="${DATA} 480w">`));
});

test('srcset: two data: URLs in one list are both allowed', () => {
  ok(page(`<img alt="" srcset="${DATA} 1x, ${DATA} 2x">`));
});

test('srcset: a data: URL whose payload half looks like a path is still one candidate', () => {
  // The regression case in its purest form: split on commas and the payload reads as a
  // relative path, which the old code then rejected as external_url.
  ok(page('<img alt="" srcset="data:image/png;base64,cat.png">'));
  ok(page('<img alt="" srcset="data:image/png;base64,cat.png 1x">'));
});

test('srcset: a data: URL with a second comma inside the payload is still one candidate', () => {
  ok(page('<img alt="" srcset="data:image/png;base64,AAAA,BBBB 1x">'));
});

test('srcset: a data: candidate does not corrupt the candidates after it', () => {
  // The relative URL is still rejected under the existing rules, and it is the only
  // violation: the data: candidate before it produced none.
  const r = bad(page(`<img alt="" srcset="${DATA} 1x, cat.png 2x">`), 'external_url');
  assert.equal(r.violations.filter((v) => v.rule === 'external_url').length, 1, JSON.stringify(r.violations));
});

test('srcset: an external https URL still rejects as external_url', () => {
  bad(page('<img alt="" srcset="https://e.example/a.png 1x">'), 'external_url');
});

test('srcset: a relative URL still rejects as external_url', () => {
  bad(page('<img alt="" srcset="cat.png 1x">'), 'external_url');
});

test('srcset: a javascript: candidate still rejects', () => {
  bad(page('<img alt="" srcset="javascript:alert(1) 1x">'), null);
  const r = bad(page(`<img alt="" srcset="${DATA} 1x, javascript:alert(1) 2x">`), 'external_url');
  assert.equal(r.violations.filter((v) => v.rule === 'external_url').length, 1, JSON.stringify(r.violations));
});

test('srcset: data: URLs are allowed on a source element too', () => {
  ok(page(`<picture><source srcset="${DATA}"><img alt="" src="${DATA}"></picture>`));
});
