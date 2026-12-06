const $ = (s) => document.querySelector(s);
const dlg = $('#auth');
let mode = 'signup';

const resetToken = location.hash.startsWith('#reset=') ? location.hash.slice(7) : '';
const MODES = {
  signup: { title: 'Create your account', submit: 'Create account', swap: 'Already have an account? Log in' },
  login: { title: 'Welcome back', submit: 'Log in', swap: 'New here? Create an account' },
  forgot: { title: 'Forgot your password?', submit: 'Send me a reset link', swap: 'Back to log in', help: 'Enter the email you signed up with.' },
  reset: { title: 'Choose a new password', submit: 'Save new password', swap: 'Back to log in', help: 'At least 8 characters.' },
};
function setMode(m) {
  mode = m;
  const c = MODES[m];
  $('#auth-title').textContent = c.title;
  $('#auth-submit').textContent = c.submit;
  $('#auth-submit').disabled = false;
  $('#auth-switch').textContent = c.swap;
  $('#auth-help').textContent = c.help || '';
  $('#auth-help').classList.toggle('hidden', !c.help);
  $('#email-wrap').classList.toggle('hidden', m === 'reset');
  $('#email').required = m !== 'reset';
  $('#pw-wrap').classList.toggle('hidden', m === 'forgot');
  $('#password').required = m !== 'forgot';
  $('#password').autocomplete = m === 'login' ? 'current-password' : 'new-password';
  $('#pw-label').textContent = m === 'reset' ? 'New password' : 'Password';
  $('#auth-forgot').classList.toggle('hidden', m !== 'login');
  $('#owner-wrap').classList.toggle('hidden', m !== 'signup');
  $('#auth-error').textContent = '';
  $('#auth-done').textContent = '';
}
function openAuth(m) { setMode(m); dlg.showModal(); $(m === 'reset' ? '#password' : '#email').focus(); }

document.querySelectorAll('[data-auth]').forEach((b) => b.addEventListener('click', () => openAuth(b.dataset.auth)));
document.addEventListener('click', (e) => { const b = e.target.closest('#plans [data-auth]'); if (b) openAuth(b.dataset.auth); });
$('#auth-close').addEventListener('click', () => dlg.close());
$('#auth-switch').addEventListener('click', (e) => { e.preventDefault(); setMode(mode === 'login' ? 'signup' : 'login'); });
$('#auth-forgot').addEventListener('click', (e) => { e.preventDefault(); setMode('forgot'); });
if (resetToken) { history.replaceState(null, '', '/'); openAuth('reset'); } // take the token out of the address bar
else if (location.hash === '#login') openAuth('login');

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#auth-submit');
  btn.disabled = true;
  $('#auth-error').textContent = '';
  try {
    const body = mode === 'forgot' ? { email: $('#email').value }
      : mode === 'reset' ? { token: resetToken, password: $('#password').value }
      : { email: $('#email').value, password: $('#password').value, ownerCode: $('#owner-code').value };
    const r = await fetch('/api/' + mode, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    if (mode === 'forgot') {
      $('#auth-done').textContent = j.emailed ? 'If an account uses that email, a reset link is on its way. Check your inbox and spam folder.'
        : 'Reset emails are not switched on for this site yet. Please contact support and we will send you a reset link.';
      return;
    }
    if (mode === 'reset') { $('#password').value = ''; setMode('login'); $('#auth-done').textContent = 'Password changed. Log in with your new password.'; return; }
    location.href = '/app';
  } catch (err) {
    $('#auth-error').textContent = err.message || 'Could not reach the server. Try again.';
    btn.disabled = false;
  }
});

const n = (v, unit) => (v === -1 ? `Unlimited ${unit}` : `${v} ${unit}`);
fetch('/api/config').then((r) => r.json()).then((c) => {
  document.querySelectorAll('[data-app-name]').forEach((el) => (el.textContent = c.appName));
  document.title = `${c.appName}: Instagram on autopilot`;
  $('#plans').innerHTML = ['free', 'starter', 'pro'].map((k) => {
    const p = c.plans[k];
    return `<div class="card price ${k === 'starter' ? 'best' : ''}">
      <h3>${p.name}${k === 'starter' ? ' <span class="badge">Most popular</span>' : ''}</h3>
      <div class="amt">$${p.usd}<small> / month${p.inr ? ` · ₹${p.inr}` : ''}</small></div>
      <ul>
        <li>${p.publish === -1 ? (p.posts === -1 ? 'Unlimited reels' : p.posts + ' reels a month') : 'Post ' + p.publish + ' reel to try it'}</li>
        <li>Reels written and made for your niche</li>
        <li class="${p.autopilot ? '' : 'no'}">Daily autopilot, no approving needed</li>
        <li>${n(p.rules, p.rules === 1 ? 'comment → DM keyword' : 'comment → DM keywords')}</li>
        <li class="${p.mcp ? '' : 'no'}">Run it from Claude (MCP)</li>
      </ul>
      <button class="${k === 'starter' ? 'primary' : ''}" data-auth="signup">${k === 'free' ? 'Start free' : 'Get ' + p.name}</button>
    </div>`;
  }).join('');
});
