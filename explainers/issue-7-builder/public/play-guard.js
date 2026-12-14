// The featured gift page's only script (Dec 13 redteam F1): the same self-navigation guard the
// share wrapper (g.js) runs. A second load means the gift navigated itself somewhere; a heartbeat
// that was beating and then stops while the frame is on screen means it navigated to a page whose
// load event is being held open (or froze). Either way the frame is torn down and the page says so.
// The featured sample sends no heartbeat, so for it the load guard is the one that applies.
// This file ships verbatim on both origins: explainers/issue-7-builder/public/play-guard.js and
// explainers/issue-7-gifts/public/play-guard.js. Keep the two copies identical.
(function () {
  'use strict';
  var frame = document.querySelector('[data-gift]');
  var note = document.querySelector('[data-gift-note]');
  if (!frame) return;
  var loads = 0;
  var lastAlive = 0;
  var torn = false;

  function say(text) { if (note) { note.textContent = text; note.hidden = !text; } }
  function teardown() {
    if (torn) return;
    torn = true;
    frame.remove();
    say('This gift tried to open another page, so I closed it.');
  }
  function onScreen() {
    var r = frame.getBoundingClientRect();
    return r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
  }

  frame.addEventListener('load', function () {
    loads += 1;
    if (loads > 1) teardown();
  });
  window.addEventListener('message', function (event) {
    if (torn || event.source !== frame.contentWindow) return;
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.i7 === 'gift-alive') { lastAlive = Date.now(); return; }
    if (data.i7 === 'gift-error') say('Something in this gift broke: ' + String(data.message || '').slice(0, 200));
  });
  // Switching apps throttles the gift's timers; that is not it leaving. Reset the clock.
  document.addEventListener('visibilitychange', function () { if (lastAlive) lastAlive = Date.now(); });
  setInterval(function () {
    if (torn || !lastAlive || loads < 1) return;
    if (document.visibilityState !== 'visible' || !onScreen()) { lastAlive = Date.now(); return; }
    // The reporter beats every 2 s; 7 s of silence on screen is a navigation or a freeze.
    if (Date.now() - lastAlive > 7000) teardown();
  }, 1000);
})();
