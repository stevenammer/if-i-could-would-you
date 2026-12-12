// Plain words the server puts in status messages. Words from COPY_DRAFT_ISSUE7.md where it has them; the rest are
// listed in COPY_TODO.md for Steven to approve. The contract needs some words literally: "blocked", "safety rule",
// "check pending", "used up", "busy".
import { AGENT } from './caps.mjs';

const AGENT_STEPS = AGENT.maxCalls;
const dollars = (micros) => `$${(Math.max(0, Number(micros) || 0) / 1_000_000).toFixed(2)}`;

export const MESSAGES = Object.freeze({
  failed: "Well, that didn't work. Let's see if we can figure out why.",
  uncertain: "Something went wrong partway through, and I couldn't tell if it finished. Tap Check again. The same build never counts against your budget twice.",
  specChanged: 'The plan changed after you approved it. Approve the new plan to build it.',
  resting: "The builder's taking a break, but that doesn't mean you have to. You can still take the instructions to your own AI.",
  budgetUsedUp: "You've used up your free AI budget. You can still download what you made and take the instructions to your own AI.",
  busy: "It's busy right now. Try again in a few seconds.",
  unavailable: "The AI isn't answering right now. Try again in a minute.",
  opsAccess: "The backup AI isn't switched on yet. That one's on Steven to fix. Try again later.",
  timeout: 'The AI took too long to answer. Try again.',
  blocked: "This build was blocked. The AI's safety filter didn't like something in the plan. Try different words, or take a piece out.",
  blockedCoach: "That was blocked by the AI's safety filter. Try simplifying your words.",
  tooLong: 'The AI ran out of room before it finished. Try a simpler plan.',
  usedUp: 'Free fixes used up. Asking for a fix uses a little of your free budget.',
  safetyRule: 'This build broke a safety rule twice, so I stopped it. Try taking a piece out of the plan.',
  checkPending: 'Safety check pending. The checker is down right now. You can still try your gift. Sharing and download open up once the check runs.',
  reapprove: "The main AI isn't answering, so this needs the backup AI. That changes what you approved, so approve again to keep going.",
  coachConfused: 'The coach got confused. Try saying that another way.',
  lateStart: 'That took too long to get going, so I stopped it before it cost anything. Try again.',
  // Best (agent) builds, CONTRACT v3. Words for Steven to approve are listed in COPY_TODO.md.
  tripwire: 'The build stopped for a safety check. Only what it used before it stopped counts against your budget.',
  capReached: 'The build hit the spending limit you approved before it finished. Only what it used counts against your budget.',
  agentStopped: 'The build was stopped before it finished. Only what it used counts against your budget.',
  agentTimeout: 'The build ran out of time before it finished. Only what it used counts against your budget.',
  agentFailed: "The builder couldn't finish this one. Only what it used counts against your budget. Try again, or try a simpler plan.",
  bundleSafetyRule: 'This build broke a safety rule twice, so I stopped it. Only what it used counts against your budget. Try taking a piece out of the plan.',
  specCheckPending: 'Safety check pending. The checker is down right now, so nothing was built and nothing counts against your budget. Try again in a bit.',
  specBlocked: "This plan was blocked by the safety check before anything was built. Nothing counts against your budget for the build. Try different words.",
  // Stage budgets (CONTRACT v4). Words for Steven to approve are listed in COPY_TODO.md.
  stageCapSee: "That's all the AI help this idea gets on the See step. Download your See file and keep going.",
  stageCapSpec: "That's all the AI help this plan gets on the Spec step. Edit the plan yourself from here, or approve it.",
  turnBudget: 'That try hit the budget you set before it finished. Only what it used counts against your budget. Set a bigger budget, or try again.',
  searchFailed: "Search didn't answer. That one counts toward your three searches but cost nothing. Try different words, or skip it.",
  seeIncomplete: 'Finish the questions first. Then your See file is ready.',
  questStopped: "This one needs a person, not an AI. The AI help is off for it.",
  helperConfused: 'The AI helper got confused. Try again, or keep going without it.',
  // CONTRACT v5 (see COPY_TODO.md).
  nothingToAssess: 'Bring something in first, or confirm the ones that were flagged as private.',
  imageGone: "We lost that picture partway through. Nothing counts against your budget for it. Try it again.",
  imageUnread: "We couldn't read anything in that picture. Paste the text or save it as PDF or a doc.",
  importCap: "That's 10 things brought in already. Delete one to bring in another.",
  outOfSteps: (micros) => `The builder used all ${AGENT_STEPS} of its steps before it finished. Only what it used (${dollars(micros)}) counts against your budget.`,
});
