// Report a gift, or turn off your own link with its manage code. Neither needs a session. The manage code goes in the
// request body, never in a URL.
const shareIdFrom = (text) => { const m = /\/g\/([A-Za-z0-9_-]{22,64})|^([A-Za-z0-9_-]{22,64})$/.exec(String(text).trim()); return m ? (m[1] || m[2]) : null; };
const link = document.getElementById('link');
if (location.hash.length > 1) link.value = location.hash.slice(1);
document.getElementById('report-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const err = document.getElementById('report-error');
  err.hidden = true;
  const shareId = shareIdFrom(link.value);
  const category = document.querySelector('input[name="category"]:checked')?.value;
  if (!shareId) { err.textContent = "That doesn't look like a gift link."; err.hidden = false; return; }
  if (!category) { err.textContent = "Pick what's wrong with it."; err.hidden = false; return; }
  const response = await fetch(`/api/report/${shareId}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ category, note: document.getElementById('note').value }) });
  if (!response.ok) { let m = "That didn't go through."; try { m = (await response.json()).message; } catch {} err.textContent = m; err.hidden = false; return; }
  document.getElementById('report-done').hidden = false;
});
document.getElementById('disable-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const msg = document.getElementById('disable-msg');
  const shareId = shareIdFrom(document.getElementById('d-link').value);
  if (!shareId) { msg.textContent = "That doesn't look like a gift link."; return; }
  const response = await fetch(`/api/shares/${shareId}/disable`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ manageCode: document.getElementById('d-code').value.trim() }) });
  msg.textContent = response.ok ? 'This link is off now.' : "That code doesn't match this link.";
});
