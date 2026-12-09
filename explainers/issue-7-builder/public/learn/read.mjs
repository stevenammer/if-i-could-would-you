// Read page (CONTRACT L1 section 1). A deep link /learn/<issue>#<lessonId> lands on that lesson's marker and moves
// focus there, so keyboard and screen-reader users start reading at the right spot too. No network calls.
function focusHash() {
  const id = decodeURIComponent(location.hash.slice(1));
  if (!id) return;
  const target = document.getElementById(id);
  if (!target || !target.classList.contains('lesson-mark')) return;
  for (const m of document.querySelectorAll('.lesson-mark.is-target')) m.classList.remove('is-target');
  target.classList.add('is-target');
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
window.addEventListener('hashchange', focusHash);
focusHash();
