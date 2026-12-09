// CONTRACT L1 section 1: the pure half of the curriculum build. Reads one published issue (markdown, as copied from
// stevenammer/if-i-could-would-you), renders it to HTML without changing a word, and checks that every card and quiz
// quote is verbatim in that issue. No network, no file system: scripts/learn-build.mjs does the I/O.
//
// The issues use a small, known subset of Markdown (headings, paragraphs, links, images, bold, italic, inline code,
// fenced code, block quotes, lists and one table), so this is a small renderer of our own rather than a new dependency.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

// Front matter: `---\nkey: value\n---`. Issue 6 has none; the build supplies its date.
export function parseFrontMatter(text) {
  const src = String(text).replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n/.exec(src);
  if (!m) return { meta: {}, body: src };
  const meta = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"(.*)"$/, '$1');
  }
  return { meta, body: src.slice(m[0].length) };
}

// ------------------------------------------------------------------ inline

// Splits inline markdown into tokens once, so HTML and plain text come from the same parse.
function inlineTokens(text) {
  const out = [];
  let i = 0;
  let buf = '';
  const flush = () => { if (buf) { out.push({ t: 'text', v: buf }); buf = ''; } };
  while (i < text.length) {
    const c = text[i];
    if (c === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!|>~]/.test(text[i + 1])) { buf += text[i + 1]; i += 2; continue; }
    if (c === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i) { flush(); out.push({ t: 'code', v: text.slice(i + 1, end) }); i = end + 1; continue; }
    }
    if (c === '!' && text[i + 1] === '[') {
      const m = /^!\[([^\]]*)\]\(([^)\s]+)\)/.exec(text.slice(i));
      if (m) { flush(); out.push({ t: 'img', alt: m[1], src: m[2] }); i += m[0].length; continue; }
    }
    if (c === '[') {
      const m = linkAt(text, i);
      if (m) { flush(); out.push({ t: 'link', children: inlineTokens(m.label), href: m.href }); i = m.end; continue; }
    }
    if ((c === '*' && text[i + 1] === '*') || (c === '_' && text[i + 1] === '_' && boundaryBefore(text, i))) {
      const mark = c + c;
      const end = text.indexOf(mark, i + 2);
      if (end > i + 2) { flush(); out.push({ t: 'strong', children: inlineTokens(text.slice(i + 2, end)) }); i = end + 2; continue; }
    }
    if ((c === '*' || c === '_') && text[i + 1] && text[i + 1] !== ' ' && (c === '*' || boundaryBefore(text, i))) {
      const end = findEmphasisEnd(text, i + 1, c);
      if (end > i + 1) { flush(); out.push({ t: 'em', children: inlineTokens(text.slice(i + 1, end)) }); i = end + 1; continue; }
    }
    buf += c;
    i += 1;
  }
  flush();
  return out;
}
const boundaryBefore = (text, i) => i === 0 || /[\s(["'“‘]/.test(text[i - 1]);
function findEmphasisEnd(text, from, mark) {
  for (let j = from; j < text.length; j++) {
    if (text[j] === '\\') { j += 1; continue; }
    if (text[j] === mark && text[j - 1] !== ' ' && (mark === '*' ? text[j + 1] !== '*' : !/\w/.test(text[j + 1] || ''))) return j;
  }
  return -1;
}
// [label](href), where the label may hold brackets and the href may hold balanced parentheses.
function linkAt(text, i) {
  let depth = 0;
  let j = i;
  for (; j < text.length; j++) {
    if (text[j] === '\\') { j += 1; continue; }
    if (text[j] === '[') depth += 1;
    else if (text[j] === ']') { depth -= 1; if (depth === 0) break; }
  }
  if (depth !== 0 || text[j + 1] !== '(') return null;
  let k = j + 2;
  let paren = 1;
  for (; k < text.length; k++) {
    if (text[k] === '(') paren += 1;
    else if (text[k] === ')') { paren -= 1; if (paren === 0) break; }
    else if (text[k] === ' ') return null;
  }
  if (paren !== 0) return null;
  return { label: text.slice(i + 1, j), href: text.slice(j + 2, k), end: k + 1 };
}

function tokensToText(tokens) {
  return tokens.map((t) => (t.t === 'text' || t.t === 'code' ? t.v : t.t === 'img' ? t.alt : tokensToText(t.children))).join('');
}

function tokensToHtml(tokens, opts) {
  return tokens.map((t) => {
    if (t.t === 'text') return escapeHtml(t.v);
    if (t.t === 'code') return `<code>${escapeHtml(t.v)}</code>`;
    if (t.t === 'strong') return `<strong>${tokensToHtml(t.children, opts)}</strong>`;
    if (t.t === 'em') return `<em>${tokensToHtml(t.children, opts)}</em>`;
    if (t.t === 'img') return imageHtml(t, opts);
    if (t.t === 'link') {
      const href = opts.rewriteHref ? opts.rewriteHref(t.href) : t.href;
      if (!href) return tokensToHtml(t.children, opts); // a repo-relative link with nothing to point at: keep the words
      const external = /^https?:\/\//i.test(href);
      return `<a href="${escapeHtml(href)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${tokensToHtml(t.children, opts)}</a>`;
    }
    return '';
  }).join('');
}
function imageHtml(t, opts) {
  const src = opts.rewriteSrc ? opts.rewriteSrc(t.src) : t.src;
  if (!src) return '';
  return `<img src="${escapeHtml(src)}" alt="${escapeHtml(t.alt)}" decoding="async">`;
}

export const inlineText = (text) => tokensToText(inlineTokens(text));
export const inlineHtml = (text, opts = {}) => tokensToHtml(inlineTokens(text), opts);

// ------------------------------------------------------------------ blocks

// Returns [{ kind, html, text, raw }]: one entry per top-level block, so lesson anchors can attach to a block.
export function parseBlocks(body) {
  const lines = String(body).replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  const isBlank = (l) => !l || !l.trim();
  const startsBlock = (l) => /^(#{1,6}\s|```|>|\s*[-*]\s|\s*\d+\.\s|\|)/.test(l) || /^!\[[^\]]*\]\([^)]+\)\s*$/.test(l);
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) { i += 1; continue; }
    let m;
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) { blocks.push({ kind: 'heading', level: m[1].length, src: m[2] }); i += 1; continue; }
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim();
      const code = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) { code.push(lines[i]); i += 1; }
      i += 1;
      blocks.push({ kind: 'code', lang, code: code.join('\n') });
      continue;
    }
    if (/^>/.test(line)) {
      const q = [];
      while (i < lines.length && /^>/.test(lines[i])) { q.push(lines[i].replace(/^>\s?/, '')); i += 1; }
      blocks.push({ kind: 'quote', src: q.join(' ').trim() });
      continue;
    }
    if (/^\s*[-*]\s/.test(line) || /^\s*\d+\.\s/.test(line)) {
      const ordered = /^\s*\d+\.\s/.test(line);
      const items = [];
      while (i < lines.length && (ordered ? /^\s*\d+\.\s/ : /^\s*[-*]\s/).test(lines[i])) {
        items.push(lines[i].replace(ordered ? /^\s*\d+\.\s+/ : /^\s*[-*]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: ordered ? 'ol' : 'ul', items });
      continue;
    }
    if (/^\|/.test(line)) {
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) { rows.push(lines[i]); i += 1; }
      blocks.push({ kind: 'table', rows });
      continue;
    }
    if ((m = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(line))) { blocks.push({ kind: 'figure', alt: m[1], src: m[2] }); i += 1; continue; }
    const para = [line];
    i += 1;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i])) { para.push(lines[i]); i += 1; }
    blocks.push({ kind: 'p', src: para.join('\n') });
  }
  return blocks;
}

const cells = (row) => row.replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());

export function renderBlock(b, opts = {}) {
  switch (b.kind) {
    case 'heading': {
      const level = Math.min(6, b.level + 1); // the page has its own h1 (the issue title)
      return { html: `<h${level}>${inlineHtml(b.src, opts)}</h${level}>`, text: inlineText(b.src) };
    }
    case 'code':
      return { html: `<pre class="article-code"><code${b.lang ? ` data-lang="${escapeHtml(b.lang)}"` : ''}>${escapeHtml(b.code)}</code></pre>`, text: b.code };
    case 'quote':
      return { html: `<blockquote><p>${inlineHtml(b.src, opts)}</p></blockquote>`, text: inlineText(b.src) };
    case 'ul': case 'ol':
      return { html: `<${b.kind}>${b.items.map((it) => `<li>${inlineHtml(it, opts)}</li>`).join('')}</${b.kind}>`, text: b.items.map(inlineText).join('\n') };
    case 'table': {
      const [head, sep, ...body] = b.rows;
      const hasHead = sep && /^\|?\s*:?-{3,}/.test(sep);
      const rows = hasHead ? body : b.rows;
      const th = hasHead ? `<thead><tr>${cells(head).map((c) => `<th scope="col">${inlineHtml(c, opts)}</th>`).join('')}</tr></thead>` : '';
      const tb = `<tbody>${rows.map((r) => `<tr>${cells(r).map((c) => `<td>${inlineHtml(c, opts)}</td>`).join('')}</tr>`).join('')}</tbody>`;
      const text = [...(hasHead ? [head] : []), ...rows].map((r) => cells(r).map(inlineText).join(' ')).join('\n');
      return { html: `<div class="table-wrap"><table>${th}${tb}</table></div>`, text };
    }
    case 'figure': {
      const img = imageHtml({ alt: b.alt, src: b.src }, opts);
      return { html: img ? `<figure class="article-art">${img}<figcaption>${escapeHtml(b.alt)}</figcaption></figure>` : '', text: b.alt };
    }
    default:
      return { html: `<p>${inlineHtml(b.src, opts).replace(/\n/g, '<br>')}</p>`, text: inlineText(b.src).replace(/\n/g, ' ') };
  }
}

// The whole issue: rendered blocks plus the plain text of each (what a reader actually sees).
export function renderIssue(markdown, opts = {}) {
  const { meta, body } = parseFrontMatter(markdown);
  const blocks = parseBlocks(body).map((b) => ({ ...b, ...renderBlock(b, opts) }));
  const h1 = blocks.findIndex((b) => b.kind === 'heading' && b.level === 1);
  const title = meta.title || (h1 >= 0 ? blocks[h1].text : '');
  // The h1 becomes the page's own heading, so it isn't repeated inside the article.
  const articleBlocks = blocks.filter((_, i) => i !== h1);
  return { meta, title, blocks: articleBlocks };
}

// ------------------------------------------------------------------ quotes

// A quote counts only if it's verbatim in the issue's source file AND in the text a reader sees (one block).
// Nothing is normalized: curly quotes, dashes and spacing must match exactly.
// A quote is verbatim when it's word for word in one block as the reader sees it (escapes undone, link text not link
// syntax). Whitespace runs count as one space on both sides and the quote is trimmed; case and punctuation are exact.
// A match counts only on word boundaries: the characters right before and after it can't be a letter, digit,
// underscore or apostrophe (a period is fine), so "he loop" doesn't match inside "The loop".
const WORDCHAR = /[\p{L}\p{N}_'\u2019]/u;
const flat = (text) => String(text).replace(/\s+/g, ' ').trim();
function foundOnWordBoundaries(q, text) {
  for (let i = text.indexOf(q); i !== -1; i = text.indexOf(q, i + 1)) {
    if (WORDCHAR.test(text[i - 1] || '') || WORDCHAR.test(text[i + q.length] || '')) continue;
    return true;
  }
  return false;
}
export function quoteIsVerbatim(quote, { blocks }) {
  if (typeof quote !== 'string') return false;
  const q = flat(quote);
  if (q.length < 12) return false;
  return blocks.some((b) => foundOnWordBoundaries(q, flat(b.text)));
}

export function blockIndexOfQuote(quote, blocks) {
  const q = flat(quote);
  return blocks.findIndex((b) => foundOnWordBoundaries(q, flat(b.text)));
}

// ------------------------------------------------------------------ generated items

export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Steven's voice on our own words (never on quotes): contractions, and he's "Steven", not "the author".
const CONTRACTIONS = [
  [/\b([Dd])o not\b/g, '$1on\u2019t'], [/\b([Dd])oes not\b/g, '$1oesn\u2019t'], [/\b([Dd])id not\b/g, '$1idn\u2019t'],
  [/\b([Ii])s not\b/g, '$1sn\u2019t'], [/\b([Aa])re not\b/g, '$1ren\u2019t'], [/\b([Cc])an ?not\b/g, '$1an\u2019t'],
  [/\b([Ww])ill not\b/g, '$1on\u2019t'], [/\b([Ww])as not\b/g, '$1asn\u2019t'], [/\b([Hh])as not\b/g, '$1asn\u2019t'],
  [/\b([Yy])ou are\b/g, '$1ou\u2019re'], [/\b([Ii])t is\b(?! (?:not|a lot)\b)/g, '$1t\u2019s'], [/\b([Tt])hat is\b/g, '$1hat\u2019s'],
  [/\b([Yy])ou will\b/g, '$1ou\u2019ll'], [/\b([Tt])hey are\b/g, '$1hey\u2019re'],
  [/\b[Tt]he author's\b/g, 'Steven\u2019s'], [/\b[Tt]he author\b/g, 'Steven'],
];
export function voice(text) {
  let out = String(text);
  for (const [re, to] of CONTRACTIONS) out = out.replace(re, to).replace(/\u2019/g, "'");
  return out;
}
const DASHES = /[–—]/;
const str = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

// Keeps only well-formed lessons, cards and quiz items whose quote is verbatim; reports everything dropped.
// Our own words (titles, fronts, backs, options, explanations) may not use em or en dashes (Steven's voice).
export function checkGenerated(issueId, generated, source) {
  const dropped = [];
  const drop = (kind, id, why) => dropped.push({ issue: issueId, kind, id: id ?? null, why });
  const lessons = [];
  const seen = new Set();
  for (const l of Array.isArray(generated?.lessons) ? generated.lessons : []) {
    const slug = String(l?.slug || '');
    if (!SLUG.test(slug) || slug.length > 48) { drop('lesson', slug, 'bad slug'); continue; }
    const lessonId = `${issueId}-${slug}`;
    if (seen.has(lessonId)) { drop('lesson', lessonId, 'duplicate'); continue; }
    if (!str(l.title, 80) || !str(l.summary, 400)) { drop('lesson', lessonId, 'missing title or summary'); continue; }
    if (DASHES.test(l.title + l.summary)) { drop('lesson', lessonId, 'dash in our own words'); continue; }
    if (!quoteIsVerbatim(l.anchorQuote, source)) { drop('lesson', lessonId, 'anchor quote not verbatim'); continue; }
    seen.add(lessonId);
    lessons.push({ lessonId, title: voice(l.title.trim()), summary: voice(l.summary.trim()), anchorQuote: l.anchorQuote });
  }
  const lessonOf = (slug) => (seen.has(`${issueId}-${slug}`) ? `${issueId}-${slug}` : null);
  const cards = [];
  (Array.isArray(generated?.cards) ? generated.cards : []).forEach((c, i) => {
    const id = `${issueId}-c${String(i + 1).padStart(2, '0')}`;
    const lessonId = lessonOf(c?.lesson);
    if (!lessonId) return drop('card', id, 'unknown lesson');
    if (!str(c.front, 240) || !str(c.back, 400)) return drop('card', id, 'missing front or back');
    if (DASHES.test(c.front + c.back)) return drop('card', id, 'dash in our own words');
    if (!quoteIsVerbatim(c.quote, source)) return drop('card', id, 'quote not verbatim');
    cards.push({ id, lessonId, front: voice(c.front.trim()), back: voice(c.back.trim()), source: { issue: issueId, quote: c.quote } });
  });
  const quiz = [];
  (Array.isArray(generated?.quiz) ? generated.quiz : []).forEach((q, i) => {
    const id = `${issueId}-q${String(i + 1).padStart(2, '0')}`;
    const lessonId = lessonOf(q?.lesson);
    if (!lessonId) return drop('quiz', id, 'unknown lesson');
    const options = Array.isArray(q.options) ? q.options : [];
    if (!str(q.question, 240) || options.length < 3 || options.length > 4 || !options.every((o) => str(o, 160))) return drop('quiz', id, 'bad question or options');
    if (new Set(options.map((o) => o.trim().toLowerCase())).size !== options.length) return drop('quiz', id, 'duplicate options');
    if (!Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex >= options.length) return drop('quiz', id, 'bad correctIndex');
    if (!str(q.explanation, 400)) return drop('quiz', id, 'missing explanation');
    if (DASHES.test(q.question + options.join('') + q.explanation)) return drop('quiz', id, 'dash in our own words');
    if (!quoteIsVerbatim(q.quote, source)) return drop('quiz', id, 'quote not verbatim');
    quiz.push({ id, lessonId, question: voice(q.question.trim()), options: options.map((o) => voice(o.trim())), correctIndex: q.correctIndex, explanation: voice(q.explanation.trim()), source: { issue: issueId, quote: q.quote } });
  });
  return { lessons, cards, quiz, dropped };
}

// Inserts each lesson's anchor before the block its anchor quote sits in. Two lessons on one block stack in order.
export function articleWithAnchors(blocks, lessons, { studyHref }) {
  const marks = new Map();
  for (const l of lessons) {
    const at = blockIndexOfQuote(l.anchorQuote, blocks);
    if (at < 0) continue;
    if (!marks.has(at)) marks.set(at, []);
    marks.get(at).push(l);
  }
  return blocks.map((b, i) => {
    const before = (marks.get(i) || []).map((l) => `<div class="lesson-mark" id="${escapeHtml(l.lessonId)}" tabindex="-1"><span class="lesson-tag">Lesson</span> <span class="lesson-title">${escapeHtml(l.title)}</span> <a class="lesson-study" href="${escapeHtml(studyHref(l))}">Study this part</a></div>`).join('');
    return before + b.html;
  }).join('\n');
}
