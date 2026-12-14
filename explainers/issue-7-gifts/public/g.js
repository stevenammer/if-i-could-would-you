// The share wrapper's only script. The gift loads by URL into a sandboxed frame from this same gift site, and only
// after the click-through. Messages from the gift are accepted only from that frame, and only as text.
(function () {
  'use strict';
  var body = document.body;
  var before = document.getElementById('before');
  var stage = document.getElementById('stage');
  var slot = document.getElementById('frame-slot');
  var note = document.getElementById('frame-note');
  var openButton = document.getElementById('open');
  var frame = null;
  var loads = 0;
  var lastAlive = 0;

  function say(text) { note.textContent = text; note.hidden = !text; }

  function close() {
    if (frame) { frame.remove(); frame = null; }
    stage.hidden = true;
    before.hidden = false;
    openButton.focus();
  }

  function teardown() {
    if (!frame) return;
    frame.remove(); frame = null;
    say('This gift tried to open another page, so I closed it.');
  }
  function onScreen() {
    if (!frame) return false;
    var r = frame.getBoundingClientRect();
    return r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
  }

  function open() {
    if (frame) return;
    loads = 0;
    lastAlive = 0;
    say('');
    frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('title', 'Your gift');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.className = 'gift';
    frame.addEventListener('load', function () {
      loads += 1;
      // A second load means the gift navigated itself somewhere. Tear it down and say so.
      if (loads > 1) teardown();
    });
    frame.src = body.getAttribute('data-raw');
    before.hidden = true;
    stage.hidden = false;
    slot.appendChild(frame);
    frame.focus();
  }

  window.addEventListener('message', function (event) {
    if (!frame || event.source !== frame.contentWindow) return;
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.i7 === 'gift-alive') { lastAlive = Date.now(); return; }
    if (data.i7 === 'gift-error') say('Something in this gift broke: ' + String(data.message || '').slice(0, 200));
  });
  // A heartbeat that was beating and then stops, while the frame is on screen, means the gift
  // navigated to a page whose load event is being held open (Dec 13 redteam F1: the slow attacker
  // page inside the trusted wrapper) or froze. Either way, tear it down instead of leaving it up:
  // the reporter beats every 2 s, so 7 s of on-screen silence is not a healthy gift. Switching
  // apps or scrolling the frame away throttles its timers; that resets the clock instead.
  document.addEventListener('visibilitychange', function () { if (lastAlive) lastAlive = Date.now(); });
  setInterval(function () {
    if (!frame || !lastAlive || loads < 1) return;
    if (document.visibilityState !== 'visible' || !onScreen()) { lastAlive = Date.now(); return; }
    if (Date.now() - lastAlive > 7000) teardown();
  }, 1000);

  openButton.addEventListener('click', open);
  document.getElementById('decline').addEventListener('click', function () {
    document.getElementById('declined').hidden = false;
    openButton.hidden = true;
  });
  document.getElementById('close').addEventListener('click', close);
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape' && frame) close(); });
})();
