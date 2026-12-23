// The publication check must catch each planted shape. Every value is random and fake, built at
// run time so this file holds nothing that looks like a secret.
//   node --test scripts/check-public.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanText, scanTree, scanHistory } from './check-public.mjs';

const none = { salt: '', hashes: new Set() };
const pick = (n, from = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789') => Array.from({ length: n }, () => from[randomInt(from.length)]).join('');
const digits = n => pick(n, '0123456789');
const phone = () => [`${randomInt(2, 10)}${digits(2)}`, `${randomInt(2, 10)}${digits(2)}`, digits(4)];
const rules = text => scanText('f.txt', text, none).map(f => f.rule);

const planted = {
  'openai-style-key': () => 'sk-' + pick(32),
  'google-api-key': () => 'AIza' + pick(35),
  'github-token': () => 'ghp_' + pick(36),
  'aws-access-key': () => 'AKIA' + pick(16),
  'private-key': () => '-----BEGIN ' + 'PRIVATE KEY-----',
  'slack-token': () => 'xoxb-' + pick(24),
  'bearer-token': () => 'Bearer ' + pick(40),
  'private-path': () => '/home/' + 'fake' + pick(6).toLowerCase() + '/notes',
  'private-network-host': () => 'fake-' + pick(6).toLowerCase() + '.ts.' + 'net',
  'claude-session-link': () => 'claude.ai/code/' + 'session_' + pick(20),
  'personal-email': () => 'fake.' + pick(8).toLowerCase() + '@' + 'gmail.com',
  'phone-number': () => phone().join('-'),
};

for (const [rule, make] of Object.entries(planted)) {
  test(`catches a planted ${rule}`, () => assert.ok(rules(`value: ${make()}\n`).includes(rule)));
}

test('catches the common ways a phone number is written', () => {
  const [a, b, c] = phone();
  for (const text of [`${a}-${b}-${c}`, `${a}.${b}.${c}`, `${a} ${b} ${c}`, `(${a}) ${b}-${c}`, `+1 ${a}-${b}-${c}`, `+1${a}${b}${c}`, `tel:+1${a}${b}${c}`, `1-${a}-${b}-${c}`]) {
    assert.ok(rules(text).includes('phone-number'), text.replace(/\d/g, '#'));
  }
});

test('leaves ids, timestamps, versions and dates alone', () => {
  for (const text of ['id 1766443200123', '2026-12-22 19:45:01', 'node 22.23.5', 'build-212-867-53090', 'size 4111 1111 1111 1111']) {
    assert.ok(!rules(text).includes('phone-number'), text);
  }
});

test('a value removed in a later commit is still reported, with its commit and file', () => {
  const root = mkdtempSync(join(tmpdir(), 'check-public-'));
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' });
  try {
    git('init', '-q');
    writeFileSync(join(root, 'notes.txt'), `call ${phone().join('-')}\n`);
    git('add', '-A'); git('commit', '-qm', 'add');
    const added = git('rev-parse', '--short', 'HEAD').trim();
    assert.deepEqual(scanTree(root, none), [{ rule: 'phone-number', name: 'notes.txt' }]);
    writeFileSync(join(root, 'notes.txt'), 'nothing here\n');
    git('commit', '-qam', 'remove');
    assert.deepEqual(scanTree(root, none), []);
    assert.ok(scanHistory(root, none).some(f => f.rule === 'phone-number' && f.name === `git-history ${added} notes.txt`));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
