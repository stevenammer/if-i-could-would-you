// "Build it yourself": a free, client-side export with zero model calls (plan 6.15, 6.18). It carries the reader's idea,
// the approved spec verbatim, the full positive output rules, the behavior checklist, a debug prompt, tool notes and
// Muse's save-and-open guide. No hidden system instructions or defence internals.
import { SAVE_GUIDE } from './save-guide.mjs';

const RULES = `- One HTML file with everything inside it: one <style> and one <script> at the end of <body>.
- Start the script with "use strict";.
- No links to other websites, no CDNs, no web fonts. Use system fonts (system-ui).
- Art is emoji or inline <svg>. Pictures only as data: URIs.
- Attach every button with addEventListener. No onclick="..." attributes.
- Find things with document.getElementById or document.querySelector.
- Show messages on the page itself (reveal a hidden element, or use <dialog>). No alert, confirm or prompt.
- Keep everything in memory. It doesn't need to save anything between visits.
- Give each thing it has to do a button with data-check="b1", data-check="b2" and so on, so you can test each one.
- Big buttons (at least 44 px), readable contrast, works with a keyboard, respects reduced motion.
- Use 100dvh for full-height layouts so phones don't cut it off.
- Keep it under 40 KB.`;

const EXAMPLE = `Example plan:
Title: Birthday Reveal for Maya
For: Maya, my sister. The moment: her birthday. Look: warm, gold and cream, big friendly type.
b1: when they tap the wrapped gift box, then the hidden message shows "Happy birthday, Maya!"
b2: when they tap "seal it back up", then the message hides again.`;

export function exportText({ see = null, spec = null } = {}) {
  const lines = [];
  lines.push('# Build it yourself', '');
  lines.push('Want to do this without my workshop next time? Take the instructions with you.', '');
  if (see?.answers?.length) {
    lines.push('## Your idea', '');
    for (const a of see.answers) lines.push(`- ${a}`);
    lines.push('');
  }
  lines.push('## Your plan', '');
  if (spec && spec.title) {
    lines.push('```json', JSON.stringify(spec, null, 2), '```', '');
  } else {
    lines.push('Write one like this (who it\'s for, the moment, the look, and each thing it does as "when ..., then ..."):', '', EXAMPLE, '');
  }
  lines.push('## The prompt to paste into your AI', '');
  lines.push('Build one self-contained HTML page as a small present, from the plan below. Output only the HTML document.', '');
  lines.push(RULES, '');
  lines.push('Here is the plan:', '', spec && spec.title ? JSON.stringify(spec, null, 2) : '(paste your plan here)', '');
  lines.push('## Check it like this', '');
  for (const b of spec?.behaviors || [{ id: 'b1', when: 'you do the first thing', then: 'the right thing happens' }]) {
    lines.push(`- [ ] ${b.id}: when ${b.when}, then ${b.then}.`);
  }
  lines.push('- [ ] Could someone use this without seeing the screen or using a mouse?', '');
  lines.push('## When it breaks', '');
  lines.push('Paste this back to the AI:', '');
  lines.push('> I tapped ___. I expected ___. Instead I got ___. Here is the error, if there was one: ___. Fix only that, keep everything else the same, and give me the whole page again as one file.', '');
  lines.push('After two fixes that don\'t land, ask: "List the three likeliest causes, then rebuild it from the plan."', '');
  lines.push('## A few notes per tool', '');
  lines.push('- Claude: artifacts lean toward React. Ask for "plain HTML, one file, no React" if you want a file you can send.');
  lines.push('- Gemini: Canvas can keep what you type. Leave private stuff out.');
  lines.push('- ChatGPT: the page arrives as a code block with Preview. Ask for one downloadable .html file.');
  lines.push('- On an iPhone, the Files preview doesn\'t run JavaScript. Open it in a browser, or have the AI host it in its own canvas.', '');
  lines.push('## Saving it and sending it', '');
  lines.push(SAVE_GUIDE.trim(), '');
  return lines.join('\n');
}
