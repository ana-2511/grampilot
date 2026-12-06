const $ = (s, el = document) => el.querySelector(s);
const main = $('#main');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
const dayOf = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long' });
const timeOf = (iso) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const lim = (v) => (v === -1 ? 'Unlimited' : v);
let me, config, home, editingBrand = false, editingId = null, lastHomeJson = '', busy = false;

async function api(method, path, body) {
  const r = await fetch('/api' + path, {
    method,
    headers: { 'X-Requested-With': 'fetch', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) { location.href = '/#login'; throw new Error('Please log in.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.');
  return j;
}
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 4000);
}
/** Run an action, show the outcome, then redraw. */
async function act(fn, done, btn) {
  if (btn) btn.disabled = true;
  try { await fn(); if (done) toast(done); } catch (err) { toast(err.message); }
  await render(true);
}
/** In-page yes/no question. The browser's own confirm box is blocked in some embedded browsers. */
function ask(message, okLabel = 'Yes') {
  const dlg = $('#ask-dlg');
  $('#ask-text').textContent = message;
  $('#ask-ok').textContent = okLabel;
  return new Promise((resolve) => {
    dlg.returnValue = '';
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    dlg.showModal();
  });
}
async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); const old = btn.textContent; btn.textContent = 'Copied ✓'; setTimeout(() => (btn.textContent = old), 1800); }
  catch { toast('Could not copy. Select the text and copy it by hand.'); }
}

// posting time is stored as minutes after midnight UTC; people pick it in their own time zone
const minToLocal = (m) => { const d = new Date(); d.setUTCHours(0, m, 0, 0); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
const localToMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); const d = new Date(); d.setHours(h, m, 0, 0); return d.getUTCHours() * 60 + d.getUTCMinutes(); };

const megaPrompt = () => `You are my Instagram growth strategist. Use the ${config.appName} connector.

1. Run analyze_profile and tell me, in five short bullets, what my niche is and what is working.
2. If my brand profile is empty, ask me for my niche and what I want to send people by DM, then save it with set_brand.
3. Write 7 reels for the next 7 days with create_reel: a hook of at most 8 words that fits my niche and what is popular right now, three useful points, and a caption with five hashtags. Schedule one per day.
4. Show me the week as a table. Ask before you approve anything or switch autopilot on.`;

// ---------- views ----------
function brandForm(b, first) {
  return `<form id="brand-form" class="inner">
    <div class="field"><label for="b-niche">Your niche, in a few words</label>
      <input id="b-niche" value="${esc(b.niche)}" maxlength="60" placeholder="home workouts, vegan baking, real estate in Pune…" required>
      <p class="hint">Every reel is written about this.</p></div>
    <div class="field"><label for="b-name">Brand or page name</label><input id="b-name" value="${esc(b.name)}" maxlength="80" placeholder="Fit Nest"></div>
    <div class="field"><label>Video colours</label>
      <div class="swatches" role="group" aria-label="Video colours">${Object.entries(home.palettes).map(([k, c]) =>
        `<button type="button" class="swatch" data-palette="${k}" aria-pressed="${b.palette === k}" style="background:linear-gradient(160deg,${c[0]},${c[1]});color:${c[2]}">${k}</button>`).join('')}</div></div>
    <div class="field"><label for="b-offer">What should people get in their DMs? (optional)</label>
      <textarea id="b-offer" rows="2" maxlength="900" placeholder="Here is the free guide: https://yoursite.com/guide">${esc(b.offer)}</textarea>
      <p class="hint">Each reel ends with “Comment <strong>${esc(b.keyword)}</strong>”. Anyone who does gets this message automatically.</p></div>
    <div class="field" style="max-width:220px"><label for="b-keyword">Comment keyword</label><input id="b-keyword" value="${esc(b.keyword)}" maxlength="20"></div>
    <div class="row"><button class="primary big">${first ? 'Save and continue' : 'Save'}</button>${first ? '' : '<button type="button" id="brand-cancel">Cancel</button>'}</div>
  </form>`;
}

function reelCard(p) {
  const posted = p.status === 'posted', approved = p.status === 'scheduled' || p.status === 'publishing';
  const frame = p.rendering ? '<div class="wait"><div class="spin"></div>Making your video…</div>'
    : !p.media_url ? '<div class="wait">No video</div>'
    : p.kind === 'reel' ? `<video src="${esc(p.media_url)}#t=0.6" preload="metadata" controls muted playsinline loop></video>`
    : `<img src="${esc(p.media_url)}" alt="" loading="lazy">`;
  const badge = posted ? '<span class="badge posted">Posted</span>' : approved ? '<span class="badge on">Approved</span>'
    : p.status === 'failed' ? '<span class="badge failed">Failed</span>' : '<span class="badge draft">Needs your yes</span>';
  return `<div class="card reel">
    <div class="day"><div>${p.scheduled_at ? dayOf(posted ? p.posted_at : p.scheduled_at) : 'No day set'}<small>${posted ? 'Posted ' + timeOf(p.posted_at) : p.scheduled_at ? timeOf(p.scheduled_at) : ''}</small></div>${badge}</div>
    <div class="frame">${frame}</div>
    <div class="hook">${esc(p.hook || p.caption.split('\n')[0])}</div>
    ${p.error ? `<div class="error">${esc(p.error)}</div>` : ''}
    ${posted && p.likes != null ? `<div class="small muted">♥ ${p.likes} · 💬 ${p.comments}</div>` : ''}
    <div class="acts">
      ${['draft', 'failed'].includes(p.status) && !p.rendering ? `<button class="primary sm" data-approve="${p.id}">Approve</button><button class="sm" data-postnow="${p.id}">Post now</button>` : ''}
      ${p.status === 'scheduled' ? `<button class="sm" data-unapprove="${p.id}">Undo approval</button>` : ''}
      ${!posted && p.status !== 'publishing' ? `<button class="sm" data-edit="${p.id}">Edit</button><button class="sm ghost danger" data-del-post="${p.id}">Delete</button>` : ''}
    </div></div>`;
}

const views = {
  async home(fresh) {
    if (fresh || !home) home = await api('GET', '/home');
    me = home.me;
    lastHomeJson = JSON.stringify(home);
    const { brand, accounts, autopilot: ap, posts, scores, stats } = home;
    const hasNiche = !!brand.niche, hasAcc = accounts.length > 0, hasPosts = posts.length > 0;
    const free = me.limits.publish !== -1;

    if (!hasNiche || !hasAcc || !hasPosts || editingBrand) {
      const cur = editingBrand || !hasNiche ? 1 : !hasAcc ? 2 : 3;
      const cls = (n, done) => (cur === n ? 'now' : done ? 'done' : 'later');
      return `<h1>${editingBrand ? 'Your niche and look' : 'Three steps, then it runs itself'}</h1>
        <p class="lead2">${editingBrand ? 'Change what your reels are about and how they look.' : 'Takes about two minutes. You can change everything later.'}</p>
        <div class="steps">
          <div class="card step ${cls(1, hasNiche)}"><div class="n">${hasNiche && cur !== 1 ? '✓' : 1}</div><div class="b"><h2>Tell us your niche</h2>
            ${cur === 1 ? brandForm(brand, !editingBrand) : hasNiche ? `<p class="muted small">${esc(brand.niche)}</p>` : ''}</div></div>
          ${editingBrand ? '' : `
          <div class="card step ${cls(2, hasAcc)}"><div class="n">${hasAcc ? '✓' : 2}</div><div class="b"><h2>Connect your Instagram</h2>
            ${cur === 2 ? `<div class="inner"><p class="muted" style="margin-bottom:14px">Needs a Business or Creator account. ${config.instagramReady ? '' : 'Live sign-in is not switched on for this site yet, so use the demo account to try everything.'}</p>
              <div class="bar">${config.instagramReady ? '<a class="btn primary big" href="/auth/instagram">Connect Instagram</a>' : ''}
              <button class="${config.instagramReady ? '' : 'primary '}big" id="demo-connect">Try with a demo account</button></div></div>` : hasAcc ? `<p class="muted small">@${esc(accounts[0].username)}</p>` : ''}</div></div>
          <div class="card step ${cls(3, false)}"><div class="n">3</div><div class="b"><h2>Make my first week of reels</h2>
            ${cur === 3 ? `<div class="inner"><p class="muted" style="margin-bottom:14px">We write 7 reels about <strong>${esc(brand.niche)}</strong> and turn them into videos. Takes about a minute.</p>
              <button class="primary big" id="make-week">Make my week of reels</button></div>` : ''}</div></div>`}
        </div>`;
    }

    const upcoming = posts.filter((p) => p.status !== 'posted').reverse();
    const done = posts.filter((p) => p.status === 'posted').slice(0, 8);
    const drafts = upcoming.filter((p) => p.status === 'draft' && !p.rendering).length;
    return `
      ${free ? `<div class="trial"><span><strong>Free trial:</strong> post ${me.limits.publish} reel to one Instagram account. ${me.usage.published >= me.limits.publish ? 'You have used it.' : 'Pick your favourite below and approve it.'}</span><a class="btn primary sm" href="#plan">See plans</a></div>` : ''}
      <div class="card pilot ${ap.enabled ? 'on' : ''}">
        <button class="switch" id="pilot-switch" role="switch" aria-checked="${ap.enabled}" aria-label="Autopilot"></button>
        <div class="txt"><h2>Autopilot is ${ap.enabled ? 'on' : 'off'}</h2>
          <p class="muted">${ap.enabled ? 'One reel goes out every day. New weeks are planned for you. You do not need to do anything.'
            : ap.allowed ? 'Switch on to post one reel every day without approving each one.' : 'Posts one reel every day with no approval needed. Included in Starter and Pro.'}</p></div>
        <div><label for="pilot-time" class="${ap.enabled ? '' : 'muted'}" style="color:inherit">Post every day at</label><input type="time" id="pilot-time" value="${minToLocal(ap.post_min)}"></div>
      </div>
      <div class="board-head"><div><h1>My week</h1><p class="muted">${drafts ? `${drafts} reel${drafts === 1 ? '' : 's'} waiting for your yes.` : upcoming.length ? 'Everything is lined up.' : 'Nothing planned. Make a new week below.'}</p></div>
        <div class="bar"><button id="make-week" class="primary">Make another week</button><button id="new-reel">Write my own reel</button><button id="edit-brand">Niche and look</button></div></div>
      <div class="board">${upcoming.map(reelCard).join('') || '<div class="card empty" style="grid-column:1/-1">No reels waiting.</div>'}</div>
      ${done.length ? `<h2 style="margin:30px 0 14px">Already posted</h2><div class="board">${done.map(reelCard).join('')}</div>` : ''}
      ${scores.length ? `<h2 style="margin:30px 0 12px">What is working</h2><div class="card feed">${scores.map((s) => `<div><span style="text-transform:capitalize">${esc(s.format)} reels</span><span class="muted small">score ${s.score} from ${s.reels} reel${s.reels === 1 ? '' : 's'}</span></div>`).join('')}
        <p class="hint">Next week leans towards the formats at the top.</p></div>` : ''}
      <h2 style="margin:30px 0 12px">Activity</h2>
      <div class="card feed">${stats.recent.length ? stats.recent.slice(0, 8).map((e) => `<div><span>${esc(e.detail)}</span><time>${when(e.created_at)}</time></div>`).join('') : '<p class="empty">Nothing yet.</p>'}</div>`;
  },

  async leads() {
    const rules = await api('GET', '/rules');
    return `<h1>Comment → DM</h1><p class="lead2">Someone comments your keyword, they get a reply and a private message. Your reels already ask for it.</p>
      <div class="card" style="margin-bottom:16px"><h2 style="margin-bottom:12px">Add a keyword</h2>
        <form id="rule-form">
          <div class="row field">
            <div style="flex:0 0 180px"><label for="r-key">Keyword</label><input id="r-key" placeholder="MENU" maxlength="40" required></div>
            <div class="grow"><label for="r-reply">Public reply (optional)</label><input id="r-reply" placeholder="Sent! Check your DMs." maxlength="300"></div>
          </div>
          <div class="field"><label for="r-dm">Private message to send</label><textarea id="r-dm" rows="2" maxlength="1000" placeholder="Hi! Here is what you asked for: https://…"></textarea></div>
          <button class="primary">Add keyword</button>
        </form></div>
      <div class="list">${rules.length ? rules.map((r) => `<div class="card">
          <div class="row"><strong style="font-size:18px">“${esc(r.keyword.toUpperCase())}”</strong><span class="badge ${r.active ? 'on' : 'off'}">${r.active ? 'on' : 'off'}</span>
            <span class="small muted">Used ${r.hits} time${r.hits === 1 ? '' : 's'}</span></div>
          ${r.comment_reply ? `<p class="small" style="margin-top:8px"><span class="muted">Reply:</span> ${esc(r.comment_reply)}</p>` : ''}
          ${r.dm_text ? `<p class="small" style="margin-top:4px"><span class="muted">Message:</span> ${esc(r.dm_text)}</p>` : ''}
          <div class="row" style="margin-top:12px"><button class="sm" data-toggle-rule="${r.id}" data-active="${r.active ? 0 : 1}">${r.active ? 'Turn off' : 'Turn on'}</button>
            <button class="sm ghost danger" data-del-rule="${r.id}">Delete</button></div></div>`).join('') : '<div class="card empty">No keywords yet.</div>'}</div>
      <div class="card" style="margin-top:16px"><h2 style="margin-bottom:10px">Try a comment</h2>
        <form id="test-form" class="row"><input class="grow" id="t-text" placeholder="Type a comment, e.g. “menu please”" required><button>Test</button></form>
        <p class="small" id="test-out" style="margin-top:10px" role="status"></p></div>`;
  },

  async connect() {
    const [accounts, k] = await Promise.all([api('GET', '/accounts'), api('GET', '/keys')]);
    const ig = new URLSearchParams(location.search).get('ig');
    return `<h1>Connect</h1><p class="lead2">Your Instagram account and your AI assistant.</p>
      ${ig === 'failed' ? '<div class="notice">Instagram sign-in did not complete. Please try again.</div>' : ''}
      <div class="card" style="margin-bottom:16px"><h2>Instagram</h2>
        ${accounts.length ? accounts.map((a) => `<div class="row" style="margin-top:12px"><strong>@${esc(a.username)}</strong>
            ${a.demo ? '<span class="badge draft">demo · nothing is sent</span>' : '<span class="badge on">connected</span>'}
            <button class="sm ghost danger" data-del-account="${a.id}">Disconnect</button></div>`).join('') : '<p class="muted small" style="margin-top:6px">Needs a Business or Creator account.</p>'}
        <div class="bar" style="margin-top:14px">
          ${config.instagramReady ? `<a class="btn primary" href="/auth/instagram">${accounts.some((a) => !a.demo) ? 'Reconnect Instagram' : 'Connect Instagram'}</a>` : ''}
          ${accounts.length ? '' : '<button id="demo-connect">Try with a demo account</button>'}</div>
        ${config.instagramReady ? '' : '<p class="hint">Live Instagram sign-in is not switched on for this site yet.</p>'}
      </div>
      <div class="card"><h2>Use it inside Claude ${me.isOwner ? '<span class="badge on">free for you</span>' : ''}</h2>
        ${me.limits.mcp ? `
          <ol class="how">
            <li>In Claude, open <strong>Customize → Connectors → Add custom connector</strong>.</li>
            <li>Name it <strong>${esc(config.appName)}</strong> and paste this address:
              <div class="copybox"><code id="mcp-url">${esc(k.mcpUrl)}</code><button data-copy="#mcp-url">Copy</button></div></li>
            <li>Press <strong>Connect</strong>, then <strong>Allow</strong>.</li>
            <li>Start a new chat and paste this prompt:
              <div class="prompt" id="mega">${esc(megaPrompt())}</div>
              <button class="primary" data-copy="#mega" style="margin-top:10px">Copy the prompt</button></li>
          </ol>
          ${k.mcpUrl.startsWith('http://localhost') ? '<div class="notice" style="margin-top:14px">Claude on the web can only reach this once the app is online with an https address. On this computer, use a key with Claude Code instead (below).</div>' : ''}
          ${k.connections ? `<p class="small" style="margin-top:12px">${k.connections} assistant${k.connections === 1 ? '' : 's'} connected. <button class="sm ghost danger" id="oauth-off">Disconnect all</button></p>` : ''}
          <details style="margin-top:18px"><summary><strong>Claude Code, Cursor and other tools (use a key)</strong></summary>
            <div id="new-key"></div>
            <div class="list" style="margin-top:12px">${k.keys.map((x) => `<div class="row"><code>${esc(x.prefix)}…</code>
              <span class="small muted">created ${when(x.created_at)}${x.last_used ? ' · last used ' + when(x.last_used) : ' · never used'}</span>
              <button class="sm ghost danger" data-del-key="${x.id}">Delete</button></div>`).join('')}</div>
            <button id="make-key" style="margin-top:12px" data-url="${esc(k.mcpUrl)}">Create a key</button></details>`
        : '<div class="notice" style="margin-top:12px">Running everything from Claude is included in Starter and Pro. <a href="#plan">See plans</a></div>'}
      </div>`;
  },

  async plan() {
    const cards = ['free', 'starter', 'pro'].map((key) => {
      const p = config.plans[key], current = me.plan === key;
      return `<div class="card price ${current ? 'best' : ''}"><h3>${p.name} ${current ? '<span class="badge">Your plan</span>' : ''}</h3>
        <div class="amt">$${p.usd}<small> / month${p.inr ? ' · ₹' + p.inr : ''}</small></div>
        <ul><li>${p.publish === -1 ? (p.posts === -1 ? 'Unlimited reels' : p.posts + ' reels a month') : `Post ${p.publish} reel to try it`}</li>
          <li>Reels written and made for your niche</li>
          <li class="${p.autopilot ? '' : 'no'}">Daily autopilot, no approving needed</li>
          <li>${lim(p.rules)} comment → DM keyword${p.rules === 1 ? '' : 's'}</li>
          <li class="${p.mcp ? '' : 'no'}">Run it from Claude</li></ul>
        ${key !== 'free' && !current && !me.isOwner ? `<button class="primary" data-upgrade="${key}">Upgrade to ${p.name}</button>` : ''}</div>`;
    }).join('');
    return `<h1>Plan</h1><p class="lead2">${me.isOwner ? 'You are on the Owner plan: everything unlimited, free.' : `You are on the ${esc(me.limits.name)} plan.`}</p>
      ${config.billing || me.isOwner ? '' : '<div class="notice">Online payment is being set up. To upgrade now, contact us and we will switch your plan on.</div>'}
      <div class="grid" style="margin-top:0">${cards}</div>`;
  },

  async admin() {
    const a = await api('GET', '/admin/users');
    return `<h1>Admin</h1><p class="lead2">Your customers and revenue. Only you can see this.</p>
      <div class="stats">
        <div class="card stat"><div class="n">${a.total}</div><div class="l">Accounts</div></div>
        <div class="card stat"><div class="n">${a.paying}</div><div class="l">Paying customers</div></div>
        <div class="card stat"><div class="n">$${a.mrrUsd}</div><div class="l">Monthly revenue (list price)</div></div>
      </div>
      <div class="card table-wrap"><table>
        <thead><tr><th>Email</th><th>Plan</th><th>Until</th><th>Joined</th><th>Set plan</th><th>Password</th></tr></thead>
        <tbody>${a.users.map((u) => `<tr><td>${esc(u.email)}</td><td><span class="badge">${esc(u.plan)}</span></td>
          <td>${u.plan_until ? when(u.plan_until) : u.sub_provider ? 'subscribed' : '—'}</td><td>${when(u.created_at)}</td>
          <td>${u.plan === 'owner' ? '—' : ['free', 'starter', 'pro'].map((p) => `<button class="sm" data-set-plan="${u.id}" data-plan="${p}">${p}</button>`).join(' ')}</td>
          <td><button class="sm" data-reset-link="${u.id}">Reset link</button></td></tr>`).join('')}</tbody>
      </table></div>
      <div id="reset-out"></div>
      <p class="hint">Setting Starter or Pro by hand gives 30 days. Useful when a customer pays you directly. “Reset link” makes a one-hour link you can send to someone who forgot their password.</p>`;
  },
};

const currentView = () => { const n = location.hash.slice(1) || 'home'; return views[n] && (n !== 'admin' || me?.isOwner) ? n : 'home'; };
async function render(fresh = true) {
  const view = currentView();
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#' + view));
  try { main.innerHTML = await views[view](fresh); } catch (err) { main.innerHTML = `<div class="card empty">${esc(err.message)}</div>`; }
}

// Keep the week fresh without disturbing someone who is typing or watching a reel.
let pollTick = 0;
async function poll() {
  const active = home?.posts.some((p) => p.rendering || p.status === 'publishing');
  const idle = currentView() === 'home' && !busy && !document.querySelector('dialog[open]') &&
    !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) && ![...document.querySelectorAll('video')].some((v) => !v.paused);
  if (idle && (active || ++pollTick % 5 === 0)) { // every 3s while videos are being made, otherwise every 15s
    try { const h = await api('GET', '/home'); if (JSON.stringify(h) !== lastHomeJson) { home = h; render(false); } } catch { /* offline: try again next time */ }
  }
  setTimeout(poll, 3000);
}

// ---------- dialogs ----------
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
$('#reel-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('POST', '/reels', { hook: $('#r-hook').value, points: [$('#r-p1').value, $('#r-p2').value, $('#r-p3').value].filter((v) => v.trim()) });
    $('#reel-dlg').close(); e.target.reset(); toast('Making your video. It appears in your week in a few seconds.'); render();
  } catch (err) { $('#reel-error').textContent = err.message; }
});
$('#edit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const w = $('#e-when').value;
  try {
    await api('PATCH', '/posts/' + editingId, { caption: $('#e-caption').value, scheduled_at: w ? new Date(w).toISOString() : null });
    $('#edit-dlg').close(); toast('Saved.'); render();
  } catch (err) { $('#edit-error').textContent = err.message; }
});

// ---------- events ----------
main.addEventListener('click', (e) => {
  const t = e.target.closest('button'); if (!t) return;
  const d = t.dataset;
  if (d.palette) { main.querySelectorAll('.swatch').forEach((s) => s.setAttribute('aria-pressed', s === t)); return; }
  if (d.copy) return copy($(d.copy).textContent, t);
  if (t.id === 'brand-cancel') { editingBrand = false; return render(false); }
  if (t.id === 'edit-brand') { editingBrand = true; return render(false).then(() => scrollTo(0, 0)); }
  if (t.id === 'demo-connect') return act(() => api('POST', '/accounts/demo'), 'Demo account connected.', t);
  if (t.id === 'make-week') {
    busy = true; t.disabled = true; t.textContent = 'Writing your reels…';
    return act(async () => { const r = await api('POST', '/week'); toast(`${r.created} reels planned. The videos are being made now.`); }).finally(() => (busy = false));
  }
  if (t.id === 'new-reel') { $('#reel-error').textContent = ''; return $('#reel-dlg').showModal(); }
  if (t.id === 'pilot-switch') {
    const on = t.getAttribute('aria-checked') !== 'true';
    if (on && !home.autopilot.allowed) { toast('Daily autopilot is part of Starter and Pro.'); location.hash = '#plan'; return; }
    const go = () => act(() => api('PUT', '/autopilot', { enabled: on, post_min: localToMin($('#pilot-time').value) }), on ? 'Autopilot is on. Sit back.' : 'Autopilot is off. Planned reels are back in drafts.');
    return on ? ask('Switch autopilot on? One reel will be posted to your Instagram every day without asking you first.', 'Switch on').then((ok) => ok && go()) : go();
  }
  if (d.approve) return act(() => api('POST', `/posts/${d.approve}/approve`, {}), 'Approved. It goes out on its day.', t);
  if (d.postnow) return ask('Post this reel to Instagram now?').then((ok) => ok && act(() => api('POST', `/posts/${d.postnow}/approve`, { scheduled_at: null }), 'Posting now.', t));
  if (d.unapprove) return act(() => api('POST', `/posts/${d.unapprove}/unapprove`), 'Moved back to drafts.', t);
  if (d.edit) {
    const p = home.posts.find((x) => x.id == d.edit); editingId = p.id;
    $('#e-caption').value = p.caption; $('#edit-error').textContent = '';
    const dt = p.scheduled_at ? new Date(p.scheduled_at) : null;
    $('#e-when').value = dt ? new Date(dt - dt.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
    return $('#edit-dlg').showModal();
  }
  if (d.delPost) return ask('Delete this reel?').then((ok) => ok && act(() => api('DELETE', '/posts/' + d.delPost), 'Reel deleted.'));
  if (d.toggleRule) return act(() => api('PATCH', '/rules/' + d.toggleRule, { active: d.active === '1' }));
  if (d.delRule) return ask('Delete this keyword?').then((ok) => ok && act(() => api('DELETE', '/rules/' + d.delRule), 'Keyword deleted.'));
  if (d.delAccount) return ask('Disconnect this account? Approved reels will stop going out.').then((ok) => ok && act(() => api('DELETE', '/accounts/' + d.delAccount), 'Disconnected.'));
  if (d.delKey) return ask('Delete this key? Tools using it will stop working.').then((ok) => ok && act(() => api('DELETE', '/keys/' + d.delKey), 'Key deleted.'));
  if (t.id === 'oauth-off') return ask('Disconnect every assistant?').then((ok) => ok && act(() => api('DELETE', '/oauth/connections'), 'Disconnected.'));
  if (t.id === 'make-key') {
    return api('POST', '/keys').then(({ key }) => {
      $('#new-key').innerHTML = `<div class="notice" style="margin-top:12px">Copy this key now. It is shown only once.</div>
        <pre>${esc(key)}</pre><p class="hint">Add it to Claude Code:</p>
        <pre>claude mcp add --transport http ${esc(config.appName.toLowerCase())} ${esc(d.url)} --header "Authorization: Bearer ${esc(key)}"</pre>`;
      t.remove();
    }).catch((err) => toast(err.message));
  }
  if (d.upgrade) { t.disabled = true; return api('POST', '/billing/checkout', { plan: d.upgrade }).then((r) => (location.href = r.url)).catch((err) => { toast(err.message); t.disabled = false; }); }
  if (d.resetLink) {
    return api('POST', `/admin/users/${d.resetLink}/reset-link`).then((r) => {
      $('#reset-out').innerHTML = `<div class="card" style="margin-top:14px"><strong>Password reset link for ${esc(r.email)}</strong><p class="hint">Works once, for one hour. Send it only to that person.</p>
        <div class="copybox"><code id="reset-url">${esc(r.link)}</code><button data-copy="#reset-url">Copy</button></div></div>`;
    }).catch((err) => toast(err.message));
  }
  if (d.setPlan) return act(() => api('POST', `/admin/users/${d.setPlan}/plan`, { plan: d.plan, days: d.plan === 'free' ? 0 : 30 }), 'Plan updated.');
});
main.addEventListener('change', (e) => {
  if (e.target.id === 'pilot-time' && e.target.value) act(() => api('PUT', '/autopilot', { post_min: localToMin(e.target.value) }), 'Posting time saved. It applies to reels planned from now on.');
});
main.addEventListener('submit', (e) => {
  e.preventDefault();
  const id = e.target.id;
  if (id === 'brand-form') {
    return act(async () => {
      await api('PUT', '/brand', { niche: $('#b-niche').value, name: $('#b-name').value, offer: $('#b-offer').value, keyword: $('#b-keyword').value,
        palette: $('.swatch[aria-pressed="true"]')?.dataset.palette || 'ocean' });
      editingBrand = false;
    }, 'Saved.');
  }
  if (id === 'rule-form') return act(() => api('POST', '/rules', { keyword: $('#r-key').value, comment_reply: $('#r-reply').value, dm_text: $('#r-dm').value }), 'Keyword added.');
  if (id === 'test-form') {
    return api('POST', '/rules/test', { text: $('#t-text').value }).then((r) => {
      $('#test-out').textContent = r.matched
        ? `Matches “${r.keyword.toUpperCase()}”. ${r.comment_reply ? 'Reply: ' + r.comment_reply + ' ' : ''}${r.dm_text ? 'Message: ' + r.dm_text : ''}`
        : 'No keyword matches this comment, so nothing would be sent.';
    }).catch((err) => toast(err.message));
  }
});
$('#logout').addEventListener('click', async () => { await api('POST', '/logout').catch(() => {}); location.href = '/'; });
window.addEventListener('hashchange', () => { editingBrand = false; render(); });

(async () => {
  [me, config] = await Promise.all([api('GET', '/me'), fetch('/api/config').then((r) => r.json())]);
  $('#app-name').textContent = config.appName;
  document.title = config.appName;
  $('#who').textContent = me.email;
  $('#nav-admin').classList.toggle('hidden', !me.isOwner);
  await render();
  setTimeout(poll, 3000);
})();
