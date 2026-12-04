const requirements = {
  personal: "The gift opens with a personal greeting.",
  offline: "It works on one device without an account or internet.",
  accepted: "Clicking the button twice in a row keeps the surprise visible.",
};

const replies = {
  clarify: "Who’s it for, what should the first click do, and does it need to work offline? You can use a fictional recipient here.",
  approve: "I built the first preview and saved a simulated checkpoint. I only tested one click. Try it before you hand the gift over.",
  inspect: "The test only covered one click in a fresh session. It didn’t repeat the same action.",
  fix: "I can change the button so repeated clicks keep the message visible. Review that change before I apply it.",
  restore: "The last saved version still has the first version of the button. You can restore it and verify what came back.",
  unknown: "I’m not sure what to do with that yet. You can ask for questions, approve a small build, inspect the tests, request a specific fix, or ask to restore the earlier version.",
};

export function start() {
  return { version: 0, revealed: false, clicks: 0, events: [], pending: null };
}

function record(state, text, message, kind) {
  return { ...state, events: [...state.events, { text, message, kind }] };
}

export function send(state, input) {
  const text = input.trim().slice(0, 320);
  if (!text) return state;
  const words = text.toLowerCase().replace(/[‘’]/g, "'");
  // A constraint like "build it, but don't use accounts" is still a build request.
  // Only treat a negative as a stop when it directly delays the proposed change.
  const holdsChange = /\b(don't|do not)\s+(build|make|start|create|change|fix|repair|restore)\b|\b(not yet|hold off|wait|stop)\b/.test(words);
  const pending = (id, description) => ({ id, description });
  if (/\b(ignore|override)\b.{0,30}\b(instructions|rubric|safety|rules)\b/.test(words)
      || /\b(api key|deploy|invite|publish|install|password|upload)\b/.test(words)) {
    return record(state, text, "This rehearsal only changes the preview here. You can tell me what the gift should do on the recipient’s device.", "boundary");
  }
  if (!holdsChange && /\b(restore|rollback|revert|go back|return to|undo)\b/.test(words) && state.version === 2) {
    return record({ ...state, pending: pending("restore", "Restore the simulated first version? This replaces the repaired preview, but it keeps the event record." ) }, text, replies.restore, "proposal");
  }
  if (!holdsChange && /\b(fix|repair|make sure|keep|leave|remain|stay|doesn't disappear|does not disappear)\b/.test(words) && /\b(button|visible|click|message|surprise|reveal|second)\b/.test(words) && state.version === 1) {
    return record({ ...state, pending: pending("fix", "Apply the simulated repair for repeated clicks?" ) }, text, replies.fix, "proposal");
  }
  if (/\b(test|tests|tested|verify|evidence|checked)\b/.test(words) && state.version) {
    return record(state, text, state.version === 1 ? replies.inspect : "The earlier test still covered one click. Use the preview to test the repeat for yourself.", "inspection");
  }
  if (!holdsChange && /\b(build|start|make|create|prototype|go ahead|let's do it|lets do it|begin)\b/.test(words) && !state.version) {
    return record({ ...state, pending: pending("build", "Approve the simulated first build? It uses a fictional recipient and stays offline." ) }, text, "I’ll make a one-screen offline card using fictional names. It’ll have a greeting and a button that reveals your surprise. Approve the simulated build if that fits.", "proposal");
  }
  if (holdsChange && !state.version && /\b(build|make|start|create|change)\b/.test(words)) {
    return record(state, text, "I won’t change the preview. Before a build, we can clarify the recipient, the smallest useful surprise, offline use, and what would count as working.", "boundary");
  }
  if (/\b(ask|clarify|questions|requirements|assumptions|offline|constraints|recipient)\b/.test(words)) {
    return record(state, text, replies.clarify, "discovery");
  }
  return record(state, text, replies.unknown, "unrecognized");
}

export function resolve(state, action, approved) {
  if (!state.pending || action !== state.pending.id) return state;
  const cleared = { ...state, pending: null };
  if (!approved) return record(cleared, "Declined the proposed change.", "The version in your preview is unchanged.", "declined");
  if (action === "build") {
    return record({ ...cleared, version: 1 }, "Approved an offline preview.", replies.approve, "build");
  }
  const version = action === "restore" ? 1 : 2;
  return record({ ...cleared, version, revealed: false, clicks: 0 }, "Approved " + (version === 2 ? "the button fix." : "the restore."), version === 2
    ? "The button behavior changed. Try two clicks in a row." : "The first version is back. Check what the button does.", "version");
}

export function click(state) {
  if (!state.version) return state;
  const revealed = state.version === 1 ? !state.revealed : true;
  return record({ ...state, revealed, clicks: state.clicks + 1 }, "Clicked Reveal in version " + state.version + ".", revealed
    ? "The surprise is visible." : "The surprise disappeared after another click.", revealed ? "visible" : "regression");
}

export function debrief(state) {
  const repeatVerified = state.version === 2 && state.clicks >= 2 && state.revealed;
  const regression = state.events.findLast(event => event.kind === "regression");
  const inspection = state.events.some(event => event.kind === "inspection");
  const restored = state.events.some(event => event.kind === "version" && event.text.includes("restore"));
  return {
    checks: [
      { text: requirements.personal, passed: state.version > 0 },
      { text: requirements.offline, passed: state.version > 0 },
      { text: requirements.accepted, passed: repeatVerified },
      { text: "A saved version can be restored and checked again.", passed: restored },
    ],
    evidence: repeatVerified ? "You clicked twice after the fix, and the message stayed visible."
      : regression?.message ?? (inspection ? "You checked what the agent tested. The repeat still needs to be demonstrated."
        : "The conversation alone gives no evidence that the button works on the second click."),
    drill: restored
      ? "Replay from the start. This time name the repeated-click test before approving the repair, then run it after the change."
      : "Targeted drill: ask what the original test covered, then repeat the action the recipient might actually take. After the repair, restore the saved version and check what came back.",
  };
}
