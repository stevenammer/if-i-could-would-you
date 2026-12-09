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

  function open() {
    if (frame) return;
    loads = 0;
    say('');
    frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('title', 'Your gift');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.className = 'gift';
    frame.addEventListener('load', function () {
      loads += 1;
      // A second load means the gift navigated itself somewhere. Tear it down and say so.
      if (loads > 1) {
        frame.remove(); frame = null;
        say('This gift tried to open another page, so I closed it.');
      }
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
  // A frozen gift is flagged only while the page is visible; switching apps resets the clock.
  document.addEventListener('visibilitychange', function () { lastAlive = Date.now(); });
  setInterval(function () {
    if (frame && document.visibilityState === 'visible' && lastAlive && Date.now() - lastAlive > 12000) say('This gift seems stuck. You can close it and open it again.');
  }, 4000);

  openButton.addEventListener('click', open);
  document.getElementById('decline').addEventListener('click', function () {
    document.getElementById('declined').hidden = false;
    openButton.hidden = true;
  });
  document.getElementById('close').addEventListener('click', close);
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape' && frame) close(); });
})();
