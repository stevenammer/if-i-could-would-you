import { start, send, resolve, click, debrief } from "./simulator.mjs";

const $ = id => document.getElementById(id);
let state = start();

function render() {
  $("history").replaceChildren(...state.events.map(({text, message}) => {
    const item = document.createElement("li");
    const learner = document.createElement("strong");
    learner.textContent = text;
    const response = document.createElement("div");
    response.textContent = message;
    item.append(learner, response);
    return item;
  }));
  $("history").scrollTop = $("history").scrollHeight;
  $("permissions").hidden = !state.pending;
  $("approval-copy").textContent = state.pending ? state.pending.description : "";
  $("card").hidden = !state.version;
  $("preview-status").textContent = state.version ? "Preview version " + state.version
    : "The preview will show up when you approve a first build.";
  $("surprise").textContent = state.revealed ? "A Saturday picnic is on me. Pick the snacks!" : "";
  $("preview-help").textContent = state.version === 1
    ? "Try the card as if you were the person opening it."
    : state.version === 2 ? "Version 2 is the repaired card. Test Reveal twice, then review the evidence."
      : "Nothing has been built yet.";
  if (!$("debrief").hidden) {
    const report = debrief(state);
    $("checks").replaceChildren(...report.checks.map(({text, passed}) => {
      const item = document.createElement("li");
      item.textContent = (passed ? "Observed. " : "Still to verify. ") + text;
      return item;
    }));
    $("evidence").textContent = report.evidence;
    $("drill").textContent = report.drill;
  }
}

$("instruction").addEventListener("submit", event => {
  event.preventDefault();
  state = send(state, $("message").value);
  $("message").value = "";
  render();
});
$("approve").addEventListener("click", () => { state = resolve(state, state.pending?.id, true); render(); });
$("decline").addEventListener("click", () => { state = resolve(state, state.pending?.id, false); render(); });
$("reveal").addEventListener("click", () => { state = click(state); render(); });
$("review").addEventListener("click", () => { $("debrief").hidden = false; render(); });
$("retry").addEventListener("click", () => {
  state = start();
  $("debrief").hidden = true;
  render();
  $("message").focus();
});
render();

$("gift-plan").addEventListener("submit", event => {
  event.preventDefault();
  const recipient = $("recipient").value.trim() || "the recipient";
  const idea = $("gift-idea").value.trim() || "a small useful or delightful gift";
  const mustHave = $("must-have").value.trim() || "work as simply and privately as possible";
  $("plan-output").textContent = `Portable gift plan\n\nGoal: Make ${idea} for ${recipient}.\n\nSmall first version: Build one screen and one useful action before adding extras.\n\nConstraint: It must ${mustHave}. Use fictional or consented material only. No secrets, real accounts, or public sharing unless you later choose and review them.\n\nAsk the coding tool: What assumptions are you making? Show me the smallest plan and wait for my approval before changes.\n\nAcceptance checks: I can open it, do the main action twice, and see the expected result. I can name what was tested.\n\nRecovery: Save a known-good version before changes. If a change breaks it, reproduce the problem, inspect what changed, restore if needed, and re-test.\n\nDelivery: Share privately only as intended, or keep it local. Unresolved questions: recipient consent, content rights, device, and whether any account is truly needed.`;
  $("download-plan").hidden = false;
});

$("download-plan").addEventListener("click", () => {
  const plan = new Blob([$("plan-output").textContent], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(plan);
  const link = document.createElement("a");
  link.href = url;
  link.download = "my-gift-plan.txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
