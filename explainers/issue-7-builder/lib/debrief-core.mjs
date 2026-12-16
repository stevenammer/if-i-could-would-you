// Post-build coach debrief core (CONTRACT_LEARNING.md section 3).
// Pure functions, no I/O. Two ways to get a debrief:
//   validateDebrief cleans up what a model wrote and returns null when too little survives.
//   fallbackDebrief builds one straight from the evidence packet, deterministically.
// Reader-facing text follows the house rules: contractions, plain warm words, no em or en dashes.

const SUMMARY_MAX = 600;
const OBSERVATION_MAX = 300;
const ACTION_MAX = 300;
const NEXT_ACTION_MAX = 200;
const MAX_STRENGTHS = 4;
const MAX_IMPROVEMENTS = 4;
const MAX_NEXT_ACTIONS = 3;
const OUTCOMES = ['ready', 'failed', 'stopped'];
const SCORE_KEY = /score|grade|rating|percent/i;
// Builder fix (Issue 7): "never shows a score" covers the words too, not only score fields.
// A score grades the person: "8/10", "a score of 9", "rated 4", "85%", "stars". Plain counts like "2/2 checks passed"
// aren't scores, so valid coach text isn't thrown away for them.
const SCORE_TEXT = /\b(score|scored|scoring|grade|graded|grading)\b|\b(rating|rated) (of )?\d|\b\d+(\.\d+)?\s*(\/|out of)\s*(10|5|100)\b|\b\d+(\.\d+)?\s*%|\b(\d+|one|two|three|four|five)[- ]stars?\b|\bstar rating\b/i;
// Builder fix: drops only the sentences that read like a score; the rest stays.
function withoutScores(text) {
  if (!text) return '';
  return text.split(/(?<=[.!?])\s+/).filter((x) => !SCORE_TEXT.test(x)).join(' ').trim();
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function packetItems(packet) {
  if (!isPlainObject(packet) || !Array.isArray(packet.items)) return [];
  return packet.items;
}

function outcomeOf(packet) {
  return isPlainObject(packet) && OUTCOMES.includes(packet.outcome) ? packet.outcome : 'stopped';
}

function evidenceIdSet(packet) {
  const ids = new Set();
  for (const item of packetItems(packet)) {
    if (isPlainObject(item) && typeof item.evidenceId === 'string' && item.evidenceId) ids.add(item.evidenceId);
  }
  return ids;
}

function lessonIdSet(lessons) {
  const ids = new Set();
  if (Array.isArray(lessons)) {
    for (const lesson of lessons) {
      if (isPlainObject(lesson) && typeof lesson.lessonId === 'string' && lesson.lessonId) ids.add(lesson.lessonId);
    }
  }
  return ids;
}

// Plain text only: markup never passes through. Tags are dropped, stray angle
// brackets are removed, control characters are removed, whitespace is tidied.
function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  let text = value.replace(/<[^>]*>/g, ' ');
  text = text.replace(/[<>\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > max) text = text.slice(0, max).trimEnd();
  return text;
}

// Removes any score, grade, rating or percent field, however deep it hides.
function stripScoreFields(value) {
  if (Array.isArray(value)) return value.map(stripScoreFields);
  if (isPlainObject(value)) {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (SCORE_KEY.test(key)) continue;
      out[key] = stripScoreFields(child);
    }
    return out;
  }
  return value;
}

function cleanItemList(list, withAction, ids, lessonIds, max) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    if (out.length >= max) break;
    if (!isPlainObject(entry)) continue;
    const observation = cleanText(entry.observation, OBSERVATION_MAX);
    const kept = withoutScores(observation);
    if (!kept) continue;
    if (!Array.isArray(entry.evidenceIds) || entry.evidenceIds.length === 0) continue;
    const evidenceIds = [];
    let allReal = true;
    for (const id of entry.evidenceIds) {
      if (typeof id !== 'string' || !ids.has(id)) { allReal = false; break; }
      if (!evidenceIds.includes(id)) evidenceIds.push(id);
    }
    if (!allReal || evidenceIds.length === 0) continue;
    // Builder fix (Issue 7): the contract rejects any item whose lessonId isn't in the curriculum, so a missing one
    // is rejected too.
    if (typeof entry.lessonId !== 'string' || !lessonIds.has(entry.lessonId)) continue;
    const lessonId = entry.lessonId;
    const item = { observation: kept, evidenceIds, lessonId };
    if (withAction) {
      item.action = withoutScores(cleanText(entry.action, ACTION_MAX));
    }
    out.push(item);
  }
  return out;
}

function cleanNextActions(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    if (out.length >= MAX_NEXT_ACTIONS) break;
    const text = cleanText(entry, NEXT_ACTION_MAX);
    const kept = withoutScores(text);
    if (kept && !out.includes(kept)) out.push(kept);
  }
  return out;
}

export function validateDebrief(raw, packet, lessons) {
  if (!isPlainObject(raw)) return null;
  const ids = evidenceIdSet(packet);
  const lessonIds = lessonIdSet(lessons);
  const clean = stripScoreFields(raw);
  let summary = withoutScores(cleanText(clean.summary, SUMMARY_MAX));
  if (!cleanText(clean.summary, SUMMARY_MAX)) return null;
  const strengths = cleanItemList(clean.strengths, false, ids, lessonIds, MAX_STRENGTHS);
  const improvements = cleanItemList(clean.improvements, true, ids, lessonIds, MAX_IMPROVEMENTS);
  // Builder fix (Issue 7): a coach debrief that names no points at all (empty lists) is still a valid debrief and is
  // kept as written. Lists that held points which were all rejected, or no lists at all, are not.
  const wroteLists = Array.isArray(clean.strengths) || Array.isArray(clean.improvements);
  const hadPoints = (Array.isArray(clean.strengths) && clean.strengths.length > 0) || (Array.isArray(clean.improvements) && clean.improvements.length > 0);
  if (strengths.length === 0 && improvements.length === 0 && (!wroteLists || hadPoints)) return null;
  // Builder fix: a summary that was all score talk gives way to the first point, instead of losing the debrief.
  if (!summary) {
    const first = strengths[0] || improvements[0];
    if (!first) return null;
    summary = first.observation;
  }
  return {
    source: 'coach',
    summary,
    strengths,
    improvements,
    nextActions: cleanNextActions(clean.nextActions),
    outcome: outcomeOf(packet),
    evidence: packetItems(packet),
  };
}

// Builder addition (Issue 7): when the coach wrote a usable summary but none of its points could be tied to this
// project's record (unknown evidence or lesson ids), keep the coach's own summary and next steps word for word and
// take the points from the record-built fallback instead of throwing the whole debrief away. Null when there's no
// usable summary or no packet. The summary never carries a score.
export function salvageDebrief(raw, packet, lessons) {
  if (!isPlainObject(raw) || !isPlainObject(packet)) return null;
  const clean = stripScoreFields(raw);
  const text = cleanText(clean.summary, SUMMARY_MAX);
  const summary = withoutScores(text);
  if (!summary) return null;
  const base = fallbackDebrief(packet, lessons);
  const nextActions = cleanNextActions(clean.nextActions);
  return { ...base, source: 'coach', summary, nextActions: nextActions.length ? nextActions : base.nextActions };
}

// Fixed kind-to-lesson-keyword table for the fallback. A lesson is picked when
// its title contains one of the kind's keywords; the first match in the
// lessons list wins, so the same packet always picks the same lesson.
const KIND_LESSON_KEYWORDS = {
  goal: ['judgment', 'idea', 'start'],
  see_settled: ['question', 'audience', 'know'],
  see_open: ['question', 'context'],
  spec_version: ['plan', 'spec', 'context'],
  approval: ['permission', 'approve', 'check'],
  spend: ['budget', 'cost', 'money'],
  engine_outcome: ['stop', 'finish', 'build'],
  check_pass: ['test', 'check'],
  check_fail: ['test', 'check', 'fix'],
  confirm_pending: ['test', 'check', 'fix'],
  reader_report: ['share', 'safe', 'give'],
  fix: ['fix', 'repair', 'debug'],
  final: ['give', 'share', 'finish'],
};

function pickLessonId(kind, lessons) {
  const keywords = KIND_LESSON_KEYWORDS[kind] || [];
  if (!Array.isArray(lessons)) return null;
  for (const lesson of lessons) {
    if (!isPlainObject(lesson) || typeof lesson.lessonId !== 'string' || typeof lesson.title !== 'string') continue;
    const title = lesson.title.toLowerCase();
    if (keywords.some((word) => title.includes(word))) return lesson.lessonId;
  }
  // Builder fix (Issue 7): every point needs a real lesson, so with no keyword match it's the first lesson in the
  // list (still deterministic). null only when there are no lessons at all, and those points are dropped below.
  const first = lessons.find((l) => isPlainObject(l) && typeof l.lessonId === 'string' && l.lessonId);
  return first ? first.lessonId : null;
}

export function fallbackDebrief(packet, lessons) {
  const items = packetItems(packet);
  const outcome = outcomeOf(packet);

  const byKind = new Map();
  for (const item of items) {
    if (!isPlainObject(item) || typeof item.evidenceId !== 'string' || typeof item.kind !== 'string') continue;
    if (!byKind.has(item.kind)) byKind.set(item.kind, []);
    byKind.get(item.kind).push(item);
  }
  const idsOf = (kind) => (byKind.get(kind) || []).map((item) => item.evidenceId);
  const has = (kind) => byKind.has(kind);

  let summary;
  if (outcome === 'ready') summary = "Your gift got built, and it's ready to give.";
  else if (outcome === 'failed') summary = "The build didn't finish. Here's what happened, and what you did along the way.";
  else summary = "You stopped this build before it finished. Here's where things stand.";
  if (outcome === 'ready' && has('check_fail')) {
    summary += " The site's safety or content check flagged something on the last version, so give it a careful try before you send it.";
  }

  const strengths = [];
  const addStrength = (kind, observation) => {
    if (!has(kind) || strengths.length >= MAX_STRENGTHS) return;
    strengths.push({ observation, evidenceIds: idsOf(kind), lessonId: pickLessonId(kind, lessons) });
  };
  addStrength('goal', 'You started by saying what you wanted to make, before anything got built.');
  addStrength('see_settled', 'You knew who it was for and what would make it special.');
  if (has('spec_version')) {
    addStrength('spec_version', (byKind.get('spec_version') || []).length > 1
      ? 'You went back and sharpened the plan before building.'
      : 'You turned the idea into a written plan before building.');
  }
  addStrength('approval', 'You read the plan and approved it yourself before the build started.');
  addStrength('check_pass', 'You tested the finished gift, and the checks passed.');
  if (outcome === 'ready') addStrength('fix', "When something wasn't right, you asked for a fix instead of giving up.");

  const improvements = [];
  const addImprovement = (kind, observation, action, citeKinds = [kind]) => {
    if (improvements.length >= MAX_IMPROVEMENTS) return;
    const evidenceIds = [...new Set(citeKinds.flatMap((k) => idsOf(k)))];
    if (evidenceIds.length === 0) return;
    improvements.push({ observation, evidenceIds, action, lessonId: pickLessonId(kind, lessons) });
  };
  addImprovement('see_open',
    'A few questions were still open when you moved on.',
    "Next time, settle those before you approve, or decide out loud that you're fine leaving them open.");
  addImprovement('check_fail',
    "Some of the checks didn't pass.",
    'Try the gift yourself, tap by tap. When you ask for a fix, say what you tapped and what happened.');
  // Reader run 2, Dec 16: a fix asked for after the last "It works" is not a failed check, so it no
  // longer makes the summary say checks didn't pass. It gets its own plain point instead.
  addImprovement('confirm_pending',
    "You asked for a change after you last said it works, and the newest version hasn't had your OK yet.",
    'Try the newest version yourself, then press It works when it does.');
  addImprovement('reader_report',
    'The person who received the gift ran into a problem.',
    'Before you share next time, open the gift the way they will, on a phone if you can.');
  // Builder addition (approved copy, Dec 8): a gift that built still needs the maker to try it before it's given.
  if (outcome === 'ready' && !has('check_fail') && !has('confirm_pending')) {
    addImprovement('engine_outcome',
      'It built. Before you give it, try every part of it yourself.',
      'Tap through each thing on the plan, and check it only when it really works.',
      ['engine_outcome', 'final']);
  }
  if (outcome !== 'ready') {
    addImprovement('fix',
      "The fixes didn't get it over the line this time.",
      'Next time, try a smaller plan. Fewer moving parts means fewer surprises.');
    if (outcome === 'failed') {
      addImprovement('engine_outcome',
        "The build itself didn't finish.",
        'You can try again with the same plan, or make the plan simpler and try that.',
        ['engine_outcome', 'final']);
    }
  }
  if (outcome === 'stopped') {
    addImprovement('final',
      'You stopped before the build finished.',
      "The plan is still yours. Pick it up again when you're ready.",
      ['final', 'engine_outcome']);
  }

  const nextActions = [];
  for (const improvement of improvements) {
    if (improvement.action && nextActions.length < MAX_NEXT_ACTIONS && !nextActions.includes(improvement.action)) {
      nextActions.push(improvement.action);
    }
  }
  const defaults = outcome === 'ready'
    ? ['Give it one last try yourself before you send it.', 'Download a copy to keep, in case the link runs out.']
    : outcome === 'failed'
      ? ['Try again with a simpler plan.', 'Reread your plan and cut anything the gift can live without.']
      : ['Pick the plan back up when you\'re ready.', 'Or start fresh with a smaller idea.'];
  for (const text of defaults) {
    if (nextActions.length >= MAX_NEXT_ACTIONS) break;
    if (!nextActions.includes(text)) nextActions.push(text);
  }

  const withLesson = (list) => list.filter((item) => typeof item.lessonId === 'string');
  return {
    source: 'fallback',
    summary,
    strengths: withLesson(strengths),
    improvements: withLesson(improvements),
    nextActions,
    outcome,
    evidence: items,
  };
}
