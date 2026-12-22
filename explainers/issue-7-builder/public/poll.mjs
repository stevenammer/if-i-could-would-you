// A timer-driven poll that only runs while the tab is visible. A hidden tab makes no requests, so the hosted
// database can sleep while nobody is looking. The poll ends when the tab is hidden; the page's visibilitychange
// handler reloads the thread when the tab comes back, which starts a fresh poll if there is still something to watch.
// step() does one round and returns the delay before the next one, or null to finish.
export function visiblePoll({ isHidden, step, firstDelay, onEnd = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null;
  let ended = false;
  const end = () => { if (ended) return; ended = true; if (timer) clearTimer(timer); timer = null; onEnd(); };
  const fire = async () => {
    timer = null;
    if (ended) return;
    if (isHidden()) { end(); return; }
    let next = null;
    try { next = await step(); } catch { next = null; }
    if (ended) return;
    if (next == null) { end(); return; }
    timer = setTimer(fire, next);
  };
  if (isHidden()) { ended = true; return { stop() {}, get active() { return false; } }; }
  timer = setTimer(fire, firstDelay);
  return { stop: end, get active() { return !ended; } };
}
