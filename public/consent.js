const $ = (s) => document.querySelector(s);
const q = Object.fromEntries(new URLSearchParams(location.search));
const post = (path, body) => fetch('/api' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(body) });
const button = (label, cls, fn) => { const b = document.createElement('button'); b.textContent = label; b.className = cls; b.addEventListener('click', fn); $('#buttons').append(b); return b; };

(async () => {
  const r = await post('/oauth/request', q);
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) {
    $('#title').textContent = 'Log in first';
    $('#text').textContent = 'Log in to your account in the tab that opens, then come back here and press “I have logged in”.';
    button('Open log in', 'primary', () => window.open('/#login', '_blank'));
    button('I have logged in', '', () => location.reload());
    return;
  }
  if (!r.ok) { $('#title').textContent = 'This link is not valid'; $('#text').textContent = j.error || ''; return; }
  $('#title').textContent = `${j.name} wants to connect`;
  $('#text').textContent = `It will be able to plan, create and schedule reels, manage your comment keywords and read your stats. You will be sent back to ${j.host}.`;
  button('Deny', '', () => {
    const u = new URL(q.redirect_uri); u.searchParams.set('error', 'access_denied'); if (q.state) u.searchParams.set('state', q.state);
    location.href = u;
  });
  const allow = button('Allow', 'primary', async () => {
    allow.disabled = true;
    const a = await post('/oauth/approve', q), aj = await a.json().catch(() => ({}));
    if (a.ok) location.href = aj.redirect; else { $('#error').textContent = aj.error || 'Something went wrong.'; allow.disabled = false; }
  });
})();
