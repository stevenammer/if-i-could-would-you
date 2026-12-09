// The learning loop's links between Read, Study and Create (CONTRACT L1 sections 1 and 4).
// Adapted from my study app (my study app, public/js/learning-loop.js): the same idea (every study surface
// hands off to the next useful place, and only known, allowlisted ids ever build a link), with the sales topics,
// scenarios and destinations taken out and the newsletter's lessons put in.

const ISSUE_ID = /^issue-\d\d$/;
const LESSON_ID = /^issue-\d\d-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const issueOfLesson = (lessonId) => (LESSON_ID.test(String(lessonId)) ? String(lessonId).slice(0, 8) : null);

// Where a card or quiz answer came from: the lesson's anchor in the issue. Unknown ids get no link.
export function readBackUrl(lessonId) {
  const issue = issueOfLesson(lessonId);
  return issue ? `/learn/${issue}/#${lessonId}` : null;
}

export function studyUrl(issueId, lessonId = null) {
  if (!ISSUE_ID.test(String(issueId))) return null;
  const base = `/learn/${issueId}/study/`;
  return lessonId && issueOfLesson(lessonId) === issueId ? `${base}?lesson=${encodeURIComponent(lessonId)}` : base;
}

// The newsletter CTA and every "Make somebody a present" button open the builder straight on See (CONTRACT L1 section 2).
export const CREATE_URL = '/?start=see';

// Lessons the reader touched most recently, newest first. Only ids that exist in the curriculum count, so junk saved
// in a browser can never reach a link or a debrief.
export function recentStudiedLessons(progress, knownLessonIds, limit = 3) {
  const lessons = progress && typeof progress === 'object' ? progress.lessons || {} : {};
  return Object.entries(lessons)
    .filter(([id, rec]) => knownLessonIds.has(id) && rec && Number.isInteger(rec.attempts) && rec.attempts > 0)
    .sort((a, b) => String(b[1].lastStudiedAt || '').localeCompare(String(a[1].lastStudiedAt || '')))
    .slice(0, limit)
    .map(([id]) => id);
}
