// The fake provider (CONTRACT v2): $0, deterministic, scripted by FAKE_SCRIPT, logged to FAKE_CALL_LOG.
// Every call (spec turn, build, fix, moderation) consumes exactly one script entry, in call order; after the script runs
// out, every call is "ok". The script file is re-read on each call; if it's rewritten, the cursor starts over.
import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { ProviderError } from './errors.mjs';
import { STEPS } from '../quest.mjs';

const DEFAULT_USAGE = { promptTokenCount: 1200, candidatesTokenCount: 3000, thoughtsTokenCount: 400 };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// A valid gift for any spec: one native button per behavior (data-check="<id>") that reveals its message.
export function defaultGiftHtml(spec = {}) {
  const behaviors = Array.isArray(spec.behaviors) && spec.behaviors.length ? spec.behaviors : [{ id: 'b1', when: 'they tap the gift', then: 'a message appears' }];
  const words = Array.isArray(spec.words_to_include) && spec.words_to_include.length ? spec.words_to_include[0] : 'Made just for you.';
  const rows = behaviors.map((b, i) => `<section><button type="button" data-check="${esc(b.id)}" aria-controls="m${i}">${esc(b.when || 'Tap me')}</button><p id="m${i}" ${i === 0 ? 'data-check-message ' : ''}hidden>${esc(i === 0 ? words : b.then)}</p></section>`).join('\n');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(spec.title || 'A little gift')}</title>
<style>body{font-family:system-ui,sans-serif;min-height:100dvh;margin:0;display:grid;place-items:center;background:#fff8ec;color:#2b2118}main{max-width:32rem;padding:1.5rem;text-align:center}button{min-height:44px;min-width:44px;font-size:1.1rem;padding:.6rem 1rem;margin:.5rem;border-radius:.6rem;border:2px solid #7a4b12;background:#ffe2a8;color:#2b2118}@media (prefers-reduced-motion:reduce){*{transition:none!important}}</style>
</head><body><main><h1>${esc(spec.title || 'A little gift')}</h1>
${rows}
</main>
<script>
"use strict";
/* Each button shows or hides its own message. */
document.querySelectorAll('button[data-check]').forEach(function (button) {
  button.addEventListener('click', function () {
    var message = document.getElementById(button.getAttribute('aria-controls'));
    message.hidden = !message.hidden;
  });
});
</script></body></html>`;
}

function defaultSpecTurn(request) {
  const turn = Number(request.turn) || 1;
  if (turn <= 1) return { coach_message: "Nice idea. A few quick questions so I get it right.", phase: 'questions', questions: ['Who is it for? A first name or nickname is plenty.', "What's the moment?", 'What should they feel when they open it?'], takes: [] };
  if (turn === 2) return { coach_message: 'Here are two ways it could go.', phase: 'takes', questions: [], takes: [{ name: 'The reveal', summary: 'One tap opens a hidden message.' }, { name: 'The quiz', summary: 'Three questions about the two of you.' }] };
  return {
    coach_message: "Here's a plan. Tell me what I got wrong.", phase: 'spec_ready', questions: [], takes: [],
    spec_draft: { title: 'A little reveal', for_whom: 'a friend', moment: 'a birthday', look: 'warm and simple', behaviors: [{ id: 'b1', when: 'they tap the gift', then: 'a hidden message appears' }], words_to_include: ['Happy birthday!'], out_of_scope: ['sound'] },
  };
}

// CONTRACT v4 helpers: a plain summary with questions, and a revise proposal that keeps the plan and names one change.
function defaultSeeAssist() {
  return { summary: 'You want to fix one recurring problem with a small test you can watch, after checking what already exists.', questions: ['Who notices first when it goes wrong?', 'What would you count to know it worked?'] };
}
function defaultSpecRevise(request) {
  const spec = request.spec && typeof request.spec === 'object' ? request.spec : {};
  return { proposal: { ...spec, look: spec.look ? `${spec.look}, with bigger buttons` : 'simple, with bigger buttons' }, changes: [{ part: 'look', why: 'The outside feedback asked for bigger buttons.' }] };
}

// CONTRACT v5: a deterministic assessment of what the reader brought. A line "key: value" for one of the guide's step
// keys settles that step, quoting the line; "assume: ..." is an assumption; "ask: ..." is an open question. Steps
// nothing settles are open. Two imports that settle one key differently become a conflict in validAssessment.
export function defaultImportAssess(request) {
  const keys = new Map(STEPS.map((s) => [s.key, s]));
  const settled = [];
  const assumptions = [];
  const open = [];
  for (const imp of Array.isArray(request.imports) ? request.imports : []) {
    for (const raw of String(imp.text || '').split('\n')) {
      const line = raw.trim();
      const m = /^([a-z_]{2,20}):\s*(.{1,400})$/i.exec(line);
      if (!m) continue;
      const key = m[1].toLowerCase();
      if (keys.has(key)) settled.push({ key, answer: m[2].trim(), from: [{ importId: imp.id, quote: line.slice(0, 200) }] });
      else if (key === 'assume') assumptions.push({ text: m[2].trim(), from: [imp.id], approved: false });
      else if (key === 'ask') open.push({ key: `q${open.length + 1}`, question: m[2].trim(), why: 'You asked it yourself.' });
    }
  }
  const have = new Set(settled.map((x) => x.key));
  for (const step of STEPS) if (!have.has(step.key) && !step.options && open.length < 8) open.push({ key: step.key, question: step.question, why: "Nothing you brought says this yet." });
  return { maturity: have.size >= 20 ? 'spec' : have.size >= 3 ? 'partial' : 'idea', settled, open, assumptions, conflicts: [], opportunities: [], inferred: [] };
}

// The Vision Quest coach, deterministically: the reply works from the state the request carries. A correction
// the reader made is repeated back (so a test can see the coach was given it and honored it), then the first
// area the state says is still open gets asked about; with nothing open, the coach is ready. The extraction
// reads what the conversation settled: the three See answers come from the settled areas when they are there.
const COACH_AREA_QUESTIONS = {
  gift: 'What would you like to make?',
  who: 'Who is it for? A first name or a nickname is plenty.',
  occurrence: "What's the moment? A birthday, a thank-you, just because?",
  problem: 'What happens now, at that moment, that falls flat or goes wrong?',
  better: 'What would better look like? What should they feel when they open it?',
  details: 'What details would make it unmistakably theirs?',
  avoid: 'Anything to leave out?',
};
function defaultQuestCoach(request) {
  const state = request.questCoach?.state || {};
  const message = String(request.questCoach?.message || '');
  const fixes = Object.entries(state.fixes || {}).filter(([, f]) => f?.status === 'confirmed');
  const confirmed = new Map([...Object.entries(request.questCoach?.covered || {}), ...(state.confirmed || []).map((c) => [c.key, c.value])]);
  const settled = [];
  const lower = message.toLowerCase();
  for (const key of Object.keys(COACH_AREA_QUESTIONS)) {
    if (confirmed.has(key)) continue;
    if ((key === 'who' && /for (my|her|his|their)\b/.test(lower)) || (key === 'gift' && /(make|build|page|card|game|quiz)/.test(lower))
      || (key === 'occurrence' && /(birthday|anniversary|thank|christmas|graduation|retirement|just because)/.test(lower))
      || (key === 'problem' && /(never|always|falls flat|goes wrong|forgets|misses|boring)/.test(lower))
      || (key === 'better' && /(should|would|feel|smile|laugh|surprise)/.test(lower))) settled.push({ key, value: message.slice(0, 200) });
  }
  const coveredNow = new Set([...confirmed.keys(), ...settled.map((s) => s.key)]);
  const openCore = ['occurrence', 'problem', 'better'].filter((k) => !coveredNow.has(k));
  const assumptions = state.messages?.length ? [] : ['You want it to feel personal, not store-bought.'];
  if (fixes.length) {
    const [, fix] = fixes[fixes.length - 1];
    const original = Object.keys(state.fixes).pop();
    return { reply: `Got it. Going with this instead: ${fix.value || original}. ${openCore.length ? COACH_AREA_QUESTIONS[openCore[0]] : 'Anything else before we plan it?'}`, ready: !openCore.length, settled, assumptions: [] };
  }
  if (!openCore.length) return { reply: "I have enough. Press \"Turn this into my plan\" whenever you're ready.", ready: true, settled, assumptions };
  const ask = COACH_AREA_QUESTIONS[openCore[0]];
  return { reply: state.messages?.length ? ask : `I'm assuming you want something small and personal. ${ask}`, ready: false, settled, assumptions };
}
function defaultQuestExtract(request) {
  const state = request.questCoach?.state || {};
  const byKey = new Map([...Object.entries(request.questCoach?.covered || {}), ...(state.confirmed || []).map((c) => [c.key, c.value])]);
  const said = (key, fallback) => byKey.get(key) || fallback;
  return {
    occurrence: said('occurrence', 'Her birthday, which is next month.'),
    problem: said('problem', 'The card never arrives on time and it feels like an afterthought.'),
    better: said('better', 'A little page made just for her that she can open on the day.'),
    assumptions: ['The gift is a surprise.'],
  };
}

// CONTRACT L1 section 3: a well-formed debrief that cites the packet's own evidence and a real lesson.
export function defaultDebrief(request) {
  const ev = request.debrief?.evidenceIds || ['goal'];
  const lesson = request.debrief?.lessonIds?.[0] || null;
  return {
    summary: 'You took an idea from a sentence to a plan to a build. That is the whole loop.',
    strengths: [{ observation: 'You said who it was for before anything got built.', evidenceIds: [ev[0]], lessonId: lesson }],
    improvements: [{ observation: 'The plan could name one more thing to check.', evidenceIds: [ev[ev.length - 1]], action: 'Add one behavior you can test by tapping.', lessonId: lesson }],
    nextActions: ['Reread the lesson on context.'],
  };
}

export function createFakeProvider({ scriptPath = process.env.FAKE_SCRIPT, logPath = process.env.FAKE_CALL_LOG, now = () => new Date() } = {}) {
  let lastText = null;
  let cursor = 0;
  function nextEntry() {
    if (!scriptPath) return { kind: 'ok' };
    let text = '[]';
    let stamp = '';
    try { stamp = String(statSync(scriptPath, { bigint: true }).mtimeNs); text = readFileSync(scriptPath, 'utf8'); } catch { text = '[]'; }
    // A rewritten file (new contents or a new write time) starts the script over.
    if (`${stamp}|${text}` !== lastText) { lastText = `${stamp}|${text}`; cursor = 0; }
    let list = [];
    try { list = JSON.parse(text); } catch { list = []; }
    if (!Array.isArray(list)) list = [];
    const entry = cursor < list.length ? list[cursor] : { kind: 'ok' };
    cursor += 1;
    return entry && typeof entry === 'object' ? entry : { kind: 'ok' };
  }
  function log(call, kind, provider) {
    if (!logPath) return;
    appendFileSync(logPath, `${JSON.stringify({ call, kind, provider, at: now().toISOString() })}\n`);
  }

  return {
    name: 'fake',
    async call(request) {
      const entry = nextEntry();
      const kind = entry.kind || 'ok';
      log(request.call, kind, request.rung);
      const usage = { ...DEFAULT_USAGE, ...(entry.usage || {}) };
      const answer = () => {
        if (request.call === 'build' || request.call === 'fix') {
          return { kind: 'ok', text: typeof entry.html === 'string' ? entry.html : defaultGiftHtml(request.spec), usage, requestId: `fake-${Date.now()}` };
        }
        if (request.call === 'moderation') {
          const json = entry.json && typeof entry.json === 'object' ? entry.json : { verdict: 'allowed' };
          return { kind: 'ok', json, text: JSON.stringify(json), usage, requestId: `fake-${Date.now()}` };
        }
        if (request.call === 'import_assess') {
          const json = entry.json !== undefined ? entry.json : defaultImportAssess(request);
          return { kind: 'ok', json, text: JSON.stringify(json), usage, requestId: `fake-${Date.now()}` };
        }
        if (request.call === 'import_vision') {
          return { kind: 'ok', text: typeof entry.text === 'string' ? entry.text : 'A photo of a handwritten note: problem: the card never arrives on time.', usage, requestId: `fake-${Date.now()}` };
        }
        if (request.call === 'debrief') {
          let json = entry.json;
          if (json === undefined && typeof entry.text === 'string') { try { json = JSON.parse(entry.text); } catch { json = undefined; } }
          if (json === undefined) json = defaultDebrief(request);
          return { kind: 'ok', json, text: JSON.stringify(json), usage, requestId: `fake-${Date.now()}` };
        }
        if (request.call === 'quest_coach' || request.call === 'quest_extract') {
          const json = entry.json !== undefined ? entry.json : request.call === 'quest_coach' ? defaultQuestCoach(request) : defaultQuestExtract(request);
          return { kind: 'ok', json, text: JSON.stringify(json), usage, requestId: `fake-${Date.now()}` };
        }
        if (request.call === 'see_assist' || request.call === 'spec_revise') {
          const json = entry.json !== undefined ? entry.json : request.call === 'see_assist' ? defaultSeeAssist() : defaultSpecRevise(request);
          return { kind: 'ok', json, text: JSON.stringify(json), usage, requestId: `fake-${Date.now()}` };
        }
        const json = entry.json !== undefined ? entry.json : defaultSpecTurn(request);
        return { kind: 'ok', json, text: JSON.stringify(json), usage, requestId: `fake-${Date.now()}` };
      };
      switch (kind) {
        case 'sleep':
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, Math.max(0, Number(entry.ms) || 0));
            request.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new ProviderError(0, 'timeout')); }, { once: true });
          });
          return answer();
        case 'status':
          throw new ProviderError(Number(entry.status) || 500, String(entry.message || `fake status ${entry.status}`));
        case 'block_prompt': return { kind: 'block_prompt', text: '', usage: { promptTokenCount: usage.promptTokenCount, candidatesTokenCount: 0, thoughtsTokenCount: 0 } };
        case 'block_output': return { kind: 'block_output', text: '', usage };
        case 'max_tokens': return { kind: 'max_tokens', text: typeof entry.html === 'string' ? entry.html : '<!DOCTYPE html><html><body><p>cut o', usage };
        case 'recitation': return { kind: 'recitation', text: '', usage };
        default: return answer();
      }
    },
  };
}
