// Owner page for reports: token lives in sessionStorage only, nothing is stored or rendered beyond what the API returns.
const $ = (id) => document.getElementById(id);
const LABELS = { scam: "It's a scam or impersonation.", privacy: 'It contains private information.', harassment: "It's threatening or harassing somebody.",
  dangerous: 'It contains dangerous or inappropriate material.', copyright: "It's using copyrighted material without permission.", other: 'Something else.' };
const KEY = 'i7_admin_token';
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

async function api(path, method = 'GET') {
  const res = await fetch(path, { method, headers: { authorization: `Bearer ${sessionStorage.getItem(KEY) || ''}`, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) }, ...(method === 'POST' ? { body: '{}' } : {}) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403) { sessionStorage.removeItem(KEY); showForm(data.message || 'Owner token needed.'); throw new Error('auth'); }
  if (!res.ok) throw new Error(data.message || `Error ${res.status}`);
  return data;
}
function showForm(message) {
  $('token-form').hidden = false; $('tools').hidden = true; $('list').replaceChildren();
  $('msg').hidden = !message; $('msg').textContent = message || '';
}
async function load() {
  if (!sessionStorage.getItem(KEY)) return showForm();
  try {
    const { reports } = await api(`/api/admin/reports${$('handled').checked ? '' : '?status=new'}`);
    $('token-form').hidden = true; $('tools').hidden = false; $('msg').hidden = true;
    const rows = $('handled').checked ? reports : reports.filter((r) => r.review_status === 'new');
    if (!rows.length) return $('list').replaceChildren(el('p', {}, 'No new reports. Quiet is good.'));
    $('list').replaceChildren(...rows.map(card));
  } catch (e) { if (e.message !== 'auth') { $('msg').hidden = false; $('msg').textContent = e.message; } }
}
function card(r) {
  const box = el('section', {}, el('h2', {}, LABELS[r.category] || r.category),
    el('p', {}, r.note || 'No note.'), el('p', { className: 'hint' }, new Date(r.created_at).toLocaleString()));
  if (r.review_status !== 'new') {
    box.append(el('p', {}, r.action_taken === 'taken_down' ? 'Taken down.' : r.review_status === 'dismissed' ? 'Looked at, left up.' : r.review_status));
    return box;
  }
  const act = async (fn) => { try { await fn(); await load(); } catch (e) { if (e.message !== 'auth') { $('msg').hidden = false; $('msg').textContent = e.message; } } };
  box.append(
    el('a', { href: r.giftUrl, target: '_blank', rel: 'noreferrer', textContent: 'Open gift' }), ' ',
    el('button', { type: 'button', textContent: 'Take down', onclick: () => { if (confirm('Take this gift down for good?')) act(() => api(`/api/admin/takedown/${encodeURIComponent(r.share_id)}`, 'POST')); } }), ' ',
    el('button', { type: 'button', textContent: 'Looks fine', onclick: () => act(() => api(`/api/admin/reports/${encodeURIComponent(r.id)}/dismiss`, 'POST')) }));
  return box;
}
$('token-form').addEventListener('submit', (e) => { e.preventDefault(); sessionStorage.setItem(KEY, $('token').value.trim()); $('token').value = ''; load(); });
$('handled').addEventListener('change', load);
$('forget').addEventListener('click', () => { sessionStorage.removeItem(KEY); showForm(); });
load();
