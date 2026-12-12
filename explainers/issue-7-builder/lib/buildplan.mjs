// The build plan artifact (Dec 11, Build conversation): ONE deterministic text that is
// simultaneously the Build it! living post, the plan section of the coding prompt/packet,
// and the plan the Best agent reads in its spec file. There is no separate summary layer:
// the post the reader discusses is byte-for-byte the plan frozen into the authorized job's
// input (jobs.input_json.buildPlan) and handed to the coding agent. A discussion proposal is
// a revised copy of this text (a thread revision entry, diffed with lineDiff); it becomes
// the artifact only when the reader explicitly authorizes a build/fix applying it, at which
// point the authorization line is appended and that exact text is frozen and posted.
//
// The renderer is pure and deterministic from stored state (spec, revision, tier, operation,
// current version, queued-comment snapshot, context manifest counts). It invents nothing:
// assumptions/open questions come from the assessment the reader can already see, and queued
// comments are verbatim. Reader words stay data wherever this text is embedded in a prompt
// (tag-wrapped by the prompt builders, labeled untrusted in the agent spec file).
import { renderSpecText } from './thread.mjs';

export const BUILD_PLAN_MAX = 16 * 1024;

const tierWord = (tier) => (tier === 'best' ? 'Best' : tier === 'fast' ? 'Fast' : 'Fast or Best (not chosen yet)');

// Render the plan artifact. queuedIncluded/queuedDeferred are the authorization snapshot
// (whole comments, in thread order); before authorization the caller passes the currently
// queued comments as included so the prospective plan the reader discusses is the plan the
// next authorization would freeze, modulo tier and comments added since.
export function renderBuildPlan({
  spec = null, specRev = 0, tier = null, operation = 'build', currentVersion = null,
  queuedIncluded = [], queuedDeferred = [], assessment = null, manifest = null, report = null,
} = {}) {
  const lines = [`Build plan: ${tierWord(tier)} ${operation} from plan revision ${Number(specRev) || 0}.`];
  lines.push(currentVersion
    ? `Current version: ${currentVersion}. This ${operation} makes the next version; the current one stays until the new one passes its checks.`
    : 'Current version: none yet. This build makes version 1.');
  lines.push('', 'What to build (the approved plan, word for word):', renderSpecText(spec));
  lines.push('', 'How it will be built:');
  if (tier === 'best') {
    lines.push('- A coding agent builds a small bundle of files, runs its own checks, and fixes what fails.');
    lines.push('- It works from this plan plus the context packet behind it, and can change only this gift.');
  } else {
    lines.push('- One self-contained offline HTML page: inline style and script, no network, no saving, no logins.');
    lines.push('- Every behavior above is implemented; its main control carries that behavior\'s data-check id.');
    lines.push('- Mobile-first: 44px tap targets, labeled native buttons, keyboard-operable, reduced motion respected.');
  }
  lines.push('- The finished page must pass the safety validator and moderation check before it can be shared.');
  if (report && (report.tapped || report.expected || report.got)) {
    lines.push('', 'Fix report from trying the current version:',
      `- Tapped: ${report.tapped || ''}`, `- Expected: ${report.expected || ''}`, `- Got: ${report.got || ''}`);
  }
  const assumptions = (assessment?.assumptions || []).map((a) => a.text).filter(Boolean);
  const open = (assessment?.open || []).map((o) => o.question).filter(Boolean);
  if (assumptions.length) {
    lines.push('', 'Assumptions (not confirmed facts):');
    for (const a of assumptions) lines.push(`- ${a}`);
  }
  if (open.length) {
    lines.push('', 'Still open:');
    for (const q of open) lines.push(`- ${q}`);
  }
  if (manifest) {
    const included = Array.isArray(manifest.included) ? manifest.included.length : 0;
    const omitted = Array.isArray(manifest.omitted) ? manifest.omitted.length : 0;
    lines.push('', `Context packet: ${included} item${included === 1 ? '' : 's'} included, ${omitted} left out whole to fit (named in the packet, never silently cut).`);
  }
  if (queuedIncluded.length) {
    lines.push('', `Applying ${queuedIncluded.length} queued ${queuedIncluded.length === 1 ? 'comment' : 'comments'} in this build:`);
    for (const c of queuedIncluded) lines.push(`- (#${c.seq}, ${c.stage}) ${c.body}`);
  } else {
    lines.push('', 'No queued comments to apply.');
  }
  if (queuedDeferred.length) {
    lines.push(`Deferred to the next build (${queuedDeferred.length}):`);
    for (const c of queuedDeferred) lines.push(`- (#${c.seq}, ${c.stage}) ${c.body} Reason: ${c.reason}`);
  }
  const text = lines.join('\n');
  // The artifact is bounded like a thread entry; refusing beats slicing a plan the reader
  // approved. Callers fall back to the pre-existing short plan entry only if this throws,
  // and say so in the log (never silently).
  if (Buffer.byteLength(text) > BUILD_PLAN_MAX) throw new Error('build plan over the artifact bound; refusing rather than truncating');
  return text;
}

// The authorization line appended when a discussed proposal is applied by an explicit
// build/fix authorization, so the frozen artifact names the act that made it real.
export function authorizedPlanText(proposalText, { tier, operation, specRev }) {
  return `${String(proposalText).trimEnd()}\n\nAuthorized: ${tierWord(tier)} ${operation} from plan revision ${Number(specRev) || 0}, applying the discussed plan revision above.`;
}
