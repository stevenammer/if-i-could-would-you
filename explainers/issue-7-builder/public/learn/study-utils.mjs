// Small pure helpers for Study, split out so they can be tested.
// Ported from my study app (my study app, public/js/study-utils.js). Kept: localDayKey, StudyUserError and
// friendlyStudyError. Dropped: the sales safety-question regex (nothing here can fail a real call).

// The reader's own calendar day. A UTC day reset "moves today" mid-evening in the US.
export function localDayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const STUDY_ERROR_FALLBACK = "Something didn't go through. Try that again in a moment.";

// Only this file's own messages are shown as-is. A browser or parser error
// ("Failed to fetch", "Unexpected token '<'...") gets plain copy instead.
export class StudyUserError extends Error {}

export function friendlyStudyError(raw, copy = {}) {
  if (raw instanceof StudyUserError) return raw.message;
  const key = String(raw?.message ?? raw ?? '').trim();
  if (copy[key]) return copy[key];
  return STUDY_ERROR_FALLBACK;
}

// Five quiz questions for one lesson (or the whole scope). Misses the reader still owes come first, then fresh
// questions in curriculum order, so a retake always re-asks what they got wrong. Pure, so it can be tested.
export function pickQuizQuestions(pool, { lessonId = null, owed = [], size = 5 } = {}) {
  const inScope = pool.filter((q) => !lessonId || q.lessonId === lessonId);
  const owedQs = owed.map((id) => inScope.find((q) => q.id === id)).filter(Boolean);
  const fresh = inScope.filter((q) => !owed.includes(q.id));
  return [...owedQs, ...fresh].slice(0, size);
}

// The misses a reader owes for one issue's quiz. Reads owedQuiz[issue.id]; if that key was never written, falls back
// to the old per lesson misses for this issue's lessons (union, curriculum order). Read only, nothing is migrated.
export function owedForIssue(progress, issue) {
  const owedQuiz = progress?.owedQuiz || {};
  const clean = (v) => (Array.isArray(v) ? v.filter((id) => typeof id === 'string') : []);
  if (Object.hasOwn(owedQuiz, issue.id)) return clean(owedQuiz[issue.id]);
  const old = new Set(issue.lessons.flatMap((l) => clean(owedQuiz[l.lessonId])));
  return issue.quiz.map((q) => q.id).filter((id) => old.has(id));
}

// An issue's quiz is cleared when a pass was recorded for the issue, or when every lesson in it that has questions
// was cleared under the old per lesson quiz.
export function issueQuizCleared(progress, issue) {
  if (progress?.quizClearedIssues?.[issue.id]) return true;
  const lessonIds = issue.lessons.map((l) => l.lessonId).filter((id) => issue.quiz.some((q) => q.lessonId === id));
  return lessonIds.length > 0 && lessonIds.every((id) => progress?.quizCleared?.[id]);
}
