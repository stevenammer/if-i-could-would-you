// Ported from See it. Spec it. Send it. test/helpers/quest-fixture.mjs (Apache-2.0), pointed at lib/quest.mjs.
import { STEPS, emptyQuest, answerQuest } from '../../lib/quest.mjs';

export function completedQuest(overrides = {}, person = 'maker') {
  let doc = emptyQuest(person);
  for (const step of STEPS) {
    const fallback = step.options ? step.options.at(-1)[0] : `${step.key}: one reported example`;
    const value = overrides[step.key] ?? ({ have: 'unavailable', pay_for: 'unavailable',
      free: 'unavailable', setting: 'unavailable', playback: 'yes', risk: 'low',
      approach: 'build' }[step.key] || fallback);
    doc = answerQuest(doc, step.key, value, step.options ? 'Author checked this option.' : '');
  }
  return doc;
}
