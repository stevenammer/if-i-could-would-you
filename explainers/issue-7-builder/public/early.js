// Runs before the page paints. A link that resumes a project or opens ?start=see shouldn't flash the Start page while
// the app finds out where to go: app.mjs clears this flag as soon as it shows a step.
(function () {
  if (/#project=/.test(location.hash) || /[?&]start=see\b/.test(location.search)) document.documentElement.setAttribute('data-booting', '');
})();
