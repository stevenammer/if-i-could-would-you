// CONTRACT L1 section 1: copies the published issues and their art from a checkout of stevenammer/if-i-could-would-you
// into this repo, and records exactly where they came from (repo, commit, sha256 of every file). Read-only on the source.
//   node scripts/learn-sync.mjs [--from ~/worktrees/issue7-plan-publish]
// Then: python3 scripts/learn-generate.py (offline, free Gemini) and node scripts/learn-build.mjs.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseFrontMatter, parseBlocks } from '../lib/learn/curriculum.mjs';

const here = fileURLToPath(new URL('..', import.meta.url));
const argFrom = process.argv.indexOf('--from');
const from = resolve(argFrom > 0 ? process.argv[argFrom + 1] : join(homedir(), 'worktrees', 'issue7-plan-publish'));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const git = (...args) => execFileSync('git', ['-C', from, ...args], { encoding: 'utf8' }).trim();

const commit = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain', '--', 'issues', 'covers', 'assets', 'README.md');
if (dirty) { console.error(`source has uncommitted changes under issues/covers/assets:\n${dirty}`); process.exit(1); }

const ISSUES = [1, 2, 3, 4, 5, 6];
const files = [];
mkdirSync(join(here, 'learn', 'issues'), { recursive: true });
const artRoot = join(here, 'public', 'learn', 'art');

for (const n of ISSUES) {
  const id = `issue-0${n}`;
  const mdPath = join(from, 'issues', `${id}.md`);
  const md = readFileSync(mdPath);
  writeFileSync(join(here, 'learn', 'issues', `${id}.md`), md);
  files.push({ path: `issues/${id}.md`, sha256: sha(md), to: `learn/issues/${id}.md` });
  const { meta, body } = parseFrontMatter(md.toString('utf8'));
  // The date: front matter, or (issue 6 has none) the day the file was first committed.
  if (!meta.date) {
    const first = git('log', '--diff-filter=A', '--format=%ad', '--date=short', '--', `issues/${id}.md`).split('\n').pop();
    files[files.length - 1].firstCommitted = first;
  }
  const art = [];
  const cover = join(from, 'covers', `${id}-cover.png`);
  if (existsSync(cover)) art.push({ from: cover, rel: `covers/${id}-cover.png` });
  for (const b of parseBlocks(body)) {
    if (b.kind !== 'figure' || !/^\.\.\/assets\//.test(b.src)) continue;
    art.push({ from: join(from, b.src.replace(/^\.\.\//, '')), rel: b.src.replace(/^\.\.\//, '') });
  }
  for (const a of art) {
    const dest = join(artRoot, id, basename(a.rel));
    mkdirSync(join(artRoot, id), { recursive: true });
    copyFileSync(a.from, dest);
    files.push({ path: a.rel, sha256: sha(readFileSync(a.from)), to: `public/learn/art/${id}/${basename(a.rel)}` });
  }
}
// The README's issue list names each issue's explainer links (Issue 2's explainer isn't linked in its own text).
const readme = readFileSync(join(from, 'README.md'));
writeFileSync(join(here, 'learn', 'README.source.md'), readme);
files.push({ path: 'README.md', sha256: sha(readme), to: 'learn/README.source.md' });

const source = { repo: 'stevenammer/if-i-could-would-you', commit, syncedFrom: 'local checkout (read-only)', files };
writeFileSync(join(here, 'learn', 'SOURCE.json'), `${JSON.stringify(source, null, 2)}\n`);
console.log(`synced ${files.length} files from ${commit}`);
