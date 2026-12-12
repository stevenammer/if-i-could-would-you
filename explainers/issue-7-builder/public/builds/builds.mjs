// My builds (CONTRACT L1 section 4): the reader's own projects (the cookie identity), newest first, with each one's
// stage, last version, spend and debrief. Resume opens the exact stage; Start a new build never touches older ones.
// Every value from the server is set with textContent.
const STAGES = { see: 'See it!', spec: 'Spec it!', approve: 'Spend it!', send: 'Spend it!', try: 'Build it!', give: 'Ready to share' };
const $ = (s) => document.querySelector(s);
const money = (micros) => `$${(Math.max(0, Number(micros) || 0) / 1_000_000).toFixed(2)}`;

function row(b) {
  const li = document.createElement('li');
  li.className = 'build-card';
  li.dataset.build = b.id;
  const h = document.createElement('h2');
  h.textContent = b.title;
  const facts = document.createElement('p');
  facts.className = 'build-facts';
  const when = new Date(b.updatedAt);
  facts.textContent = [`${STAGES[b.stage] || b.stage}`, b.lastVersion ? `Version ${b.lastVersion}` : 'Not built yet',
    `AI spend ${money(b.spentMicros)}`, b.hasDebrief ? 'Debrief ready' : null, `Last touched ${when.toLocaleDateString()}`].filter(Boolean).join(' · ');
  const actions = document.createElement('p');
  actions.className = 'row';
  const resume = document.createElement('a');
  resume.className = 'button primary';
  resume.href = `/#project=${encodeURIComponent(b.id)}`;
  resume.textContent = 'Resume';
  resume.setAttribute('aria-label', `Resume ${b.title}`);
  actions.append(resume);
  if (b.hasDebrief) {
    const d = document.createElement('a');
    d.className = 'button';
    d.href = `/#project=${encodeURIComponent(b.id)}&debrief`;
    d.textContent = 'Read the debrief';
    actions.append(d);
  }
  li.append(h, facts, actions);
  return li;
}

async function boot() {
  try {
    const response = await fetch('/api/builds', { credentials: 'same-origin' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { builds } = await response.json();
    const list = $('#builds');
    list.textContent = '';
    for (const b of builds) list.append(row(b));
    $('#builds-status').textContent = builds.length ? `${builds.length} build${builds.length === 1 ? '' : 's'}.` : "Nothing here yet. Start one, it's free.";
  } catch {
    $('#builds-status').textContent = '';
    const e = $('#builds-error');
    e.textContent = "Couldn't load your builds. Try again in a moment.";
    e.hidden = false;
  }
}
boot();
