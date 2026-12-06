import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, cfg, PLANS, all, get, run, now, effectivePlan, hashPassword, checkPassword, sign, unsign, safeEqual, hmacHex,
  createSession, userFromSession, destroySession, createApiKey, mailReady, createResetLink, resetPassword, sendMail,
} from './lib/core.js';
import * as svc from './lib/service.js';
import { billingProvider, createCheckout, razorpayWebhook, stripeWebhook } from './lib/billing.js';
import { mcpRequest } from './lib/mcp.js';
import * as studio from './lib/studio.js';
import * as oauth from './lib/oauth.js';

const PUBLIC = path.join(ROOT, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const secure = cfg.baseUrl.startsWith('https://');
const { AppError } = svc;

// ---------- helpers ----------
function send(res, status, body, headers = {}) {
  const isJson = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
  const data = body == null ? '' : isJson ? JSON.stringify(body) : body;
  res.writeHead(status, {
    ...(isJson ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
    ...headers,
  });
  res.end(data);
}
function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new AppError('Request too large.', 413)); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function json(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try { const j = JSON.parse(raw); return j && typeof j === 'object' ? j : {}; } catch { throw new AppError('Invalid JSON.'); }
}
const cookie = (req, name) => (req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === name)?.[1];
const sessionCookie = (token, maxAge) => `gp_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

const attempts = new Map(); // ip -> { n, reset }
function rateLimit(req, max = 15, bucket = 'auth') {
  // Behind a host's proxy every visitor shares one socket address, so use the forwarded one there.
  const fwd = cfg.trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = bucket + '|' + (fwd || req.socket.remoteAddress || '?'), t = Date.now();
  const a = attempts.get(ip);
  if (!a || a.reset < t) return void attempts.set(ip, { n: 1, reset: t + 15 * 60_000 });
  if (++a.n > max) throw new AppError('Too many attempts. Please wait a few minutes.', 429);
}
setInterval(() => { const t = Date.now(); for (const [k, v] of attempts) if (v.reset < t) attempts.delete(k); }, 60_000).unref();

function serveStatic(res, file) {
  const full = path.join(PUBLIC, file);
  if (!full.startsWith(PUBLIC + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) return send(res, 404, 'Not found');
  send(res, 200, fs.readFileSync(full), {
    'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' https: data:; media-src 'self' https:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    'Cache-Control': 'no-cache',
  });
}

// ---------- API routes ----------
async function api(req, res, url, method) {
  const p = url.pathname;
  const m = (pattern) => { const r = pattern.exec(p); return r ? Number(r[1]) : null; };
  if (method !== 'GET' && !req.headers['x-requested-with']) throw new AppError('Bad request.', 403); // blocks cross-site form posts

  if (p === '/api/config' && method === 'GET') {
    return send(res, 200, { appName: cfg.appName, plans: PLANS, instagramReady: svc.instagramReady(), billing: billingProvider(), aiReady: !!cfg.anthropicKey, mailReady: mailReady() });
  }
  if (p === '/api/signup' && method === 'POST') {
    rateLimit(req);
    const b = await json(req), email = String(b.email || '').trim().toLowerCase(), password = String(b.password || '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) throw new AppError('Enter a valid email address.');
    if (password.length < 8 || password.length > 200) throw new AppError('Password must be at least 8 characters.');
    let plan = 'free';
    if (cfg.ownerEmails.includes(email)) {
      if (!cfg.ownerCode || !safeEqual(String(b.ownerCode || ''), cfg.ownerCode)) throw new AppError('This email is reserved. Enter the owner setup code to claim it.', 403);
      plan = 'owner';
    }
    if (get('SELECT id FROM users WHERE email=?', email)) throw new AppError('An account with this email already exists. Log in instead.', 409);
    const r = run('INSERT INTO users (email, pass, plan, created_at) VALUES (?,?,?,?)', email, hashPassword(password), plan, now());
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(createSession(r.lastInsertRowid), 30 * 86400) });
  }
  if (p === '/api/login' && method === 'POST') {
    rateLimit(req);
    const b = await json(req);
    const u = get('SELECT * FROM users WHERE email=?', String(b.email || '').trim().toLowerCase());
    if (!u || !checkPassword(String(b.password || ''), u.pass)) throw new AppError('Wrong email or password.', 401);
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(createSession(u.id), 30 * 86400) });
  }
  if (p === '/api/forgot' && method === 'POST') {
    rateLimit(req, 8, 'forgot');
    const u = get('SELECT id, email FROM users WHERE email=?', String((await json(req)).email || '').trim().toLowerCase());
    if (u) {
      const link = createResetLink(u.id);
      if (mailReady()) {
        await sendMail(u.email, `Reset your ${cfg.appName} password`,
          `Someone asked to reset the password for this ${cfg.appName} account.\n\nChoose a new password here (the link works once, for one hour):\n${link}\n\nIf this was not you, ignore this email. Your password stays the same.`)
          .catch((err) => console.error('reset mail:', err.message));
      } else console.log(`Password reset link for ${u.email} (email is not set up, send it yourself): ${link}`);
    }
    return send(res, 200, { ok: true, emailed: mailReady() }); // same answer whether or not the account exists
  }
  if (p === '/api/reset' && method === 'POST') {
    rateLimit(req, 15, 'reset');
    const b = await json(req), password = String(b.password || '');
    if (password.length < 8 || password.length > 200) throw new AppError('Password must be at least 8 characters.');
    if (!resetPassword(b.token, password)) throw new AppError('This reset link has expired or was already used. Ask for a new one.');
    return send(res, 200, { ok: true });
  }
  if (p === '/api/logout' && method === 'POST') {
    destroySession(cookie(req, 'gp_session'));
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  const user = userFromSession(cookie(req, 'gp_session'));
  if (!user) throw new AppError('Please log in.', 401);
  let id;

  if (p === '/api/me' && method === 'GET') return send(res, 200, svc.profile(user));
  if (p === '/api/brand' && method === 'GET') return send(res, 200, svc.getBrand(user));
  if (p === '/api/brand' && method === 'PUT') return send(res, 200, studio.saveBrand(user, await json(req)));
  if (p === '/api/home' && method === 'GET') {
    return send(res, 200, { me: svc.profile(user), brand: svc.getBrand(user), accounts: svc.listAccounts(user), autopilot: studio.getAutopilot(user),
      posts: svc.listPosts(user), scores: studio.formatScores(user), stats: svc.stats(user), palettes: studio.PALETTES });
  }
  if (p === '/api/week' && method === 'POST') return send(res, 200, await studio.generateWeek(user));
  if (p === '/api/reels' && method === 'POST') return send(res, 200, studio.createReel(user, await json(req)));
  if (p === '/api/autopilot' && method === 'PUT') return send(res, 200, studio.setAutopilot(user, await json(req)));
  if (p === '/api/oauth/request' && method === 'POST') return send(res, 200, oauth.checkRequest(await json(req)));
  if (p === '/api/oauth/approve' && method === 'POST') {
    if (!PLANS[effectivePlan(user)].mcp) throw new AppError('Connecting an AI assistant is part of the paid plans. Upgrade first, then connect again.', 402);
    return send(res, 200, { redirect: oauth.approve(user, await json(req)) });
  }
  if (p === '/api/oauth/connections' && method === 'DELETE') { oauth.disconnectAll(user); return send(res, 200, { ok: true }); }
  if (p === '/api/stats' && method === 'GET') return send(res, 200, svc.stats(user));

  if (p === '/api/accounts' && method === 'GET') return send(res, 200, svc.listAccounts(user));
  if (p === '/api/accounts/demo' && method === 'POST') { svc.connectDemo(user); return send(res, 200, { ok: true }); }
  if ((id = m(/^\/api\/accounts\/(\d+)$/)) && method === 'DELETE') { svc.removeAccount(user, id); return send(res, 200, { ok: true }); }

  if (p === '/api/posts' && method === 'GET') return send(res, 200, svc.listPosts(user, url.searchParams.get('status') || undefined));
  if (p === '/api/posts' && method === 'POST') return send(res, 200, svc.createPost(user, await json(req)));
  if ((id = m(/^\/api\/posts\/(\d+)$/)) && method === 'PATCH') return send(res, 200, svc.updatePost(user, id, await json(req)));
  if ((id = m(/^\/api\/posts\/(\d+)$/)) && method === 'DELETE') { svc.deletePost(user, id); return send(res, 200, { ok: true }); }
  if ((id = m(/^\/api\/posts\/(\d+)\/approve$/)) && method === 'POST') return send(res, 200, svc.approvePost(user, id, (await json(req)).scheduled_at));
  if ((id = m(/^\/api\/posts\/(\d+)\/unapprove$/)) && method === 'POST') return send(res, 200, svc.unapprovePost(user, id));
  if (p === '/api/ai/caption' && method === 'POST') return send(res, 200, await svc.generateCaption(user, (await json(req)).topic));

  if (p === '/api/rules' && method === 'GET') return send(res, 200, svc.listRules(user));
  if (p === '/api/rules' && method === 'POST') return send(res, 200, svc.createRule(user, await json(req)));
  if (p === '/api/rules/test' && method === 'POST') return send(res, 200, svc.testComment(user, (await json(req)).text || ''));
  if ((id = m(/^\/api\/rules\/(\d+)$/)) && method === 'PATCH') return send(res, 200, svc.setRuleActive(user, id, !!(await json(req)).active));
  if ((id = m(/^\/api\/rules\/(\d+)$/)) && method === 'DELETE') { svc.deleteRule(user, id); return send(res, 200, { ok: true }); }

  if (p === '/api/keys' && method === 'GET') return send(res, 200, { mcpUrl: `${cfg.baseUrl}/mcp`, connections: oauth.listConnections(user), keys: all('SELECT id, prefix, created_at, last_used FROM api_keys WHERE user_id=? ORDER BY id DESC', user.id) });
  if (p === '/api/keys' && method === 'POST') {
    if (!PLANS[effectivePlan(user)].mcp) throw new AppError('MCP access is part of the paid plans. Upgrade to create a key.', 402);
    if (get('SELECT COUNT(*) n FROM api_keys WHERE user_id=?', user.id).n >= 5) throw new AppError('You can have up to 5 keys. Delete one first.');
    return send(res, 200, { key: createApiKey(user.id) });
  }
  if ((id = m(/^\/api\/keys\/(\d+)$/)) && method === 'DELETE') { run('DELETE FROM api_keys WHERE id=? AND user_id=?', id, user.id); return send(res, 200, { ok: true }); }

  if (p === '/api/billing/checkout' && method === 'POST') return send(res, 200, await createCheckout(user, (await json(req)).plan));

  // ----- owner admin -----
  if (p.startsWith('/api/admin/')) {
    if (effectivePlan(user) !== 'owner') throw new AppError('Not allowed.', 403);
    if (p === '/api/admin/users' && method === 'GET') {
      const users = all('SELECT id, email, plan, plan_until, sub_provider, created_at FROM users ORDER BY id DESC LIMIT 500').map((u) => ({ ...u, plan: effectivePlan(u) }));
      const paying = users.filter((u) => u.plan === 'starter' || u.plan === 'pro');
      return send(res, 200, { users, total: users.length, paying: paying.length, mrrUsd: paying.reduce((s, u) => s + PLANS[u.plan].usd, 0) });
    }
    if ((id = m(/^\/api\/admin\/users\/(\d+)\/reset-link$/)) && method === 'POST') {
      const target = get('SELECT id, email FROM users WHERE id=?', id);
      if (!target) throw new AppError('User not found.', 404);
      return send(res, 200, { email: target.email, link: createResetLink(target.id) });
    }
    if ((id = m(/^\/api\/admin\/users\/(\d+)\/plan$/)) && method === 'POST') {
      const b = await json(req), target = get('SELECT * FROM users WHERE id=?', id);
      if (!target) throw new AppError('User not found.', 404);
      if (target.plan === 'owner') throw new AppError('Owner accounts cannot be changed here.');
      if (!['free', 'starter', 'pro'].includes(b.plan)) throw new AppError('Unknown plan.');
      const days = Number(b.days) > 0 ? Math.min(Number(b.days), 3650) : null;
      run('UPDATE users SET plan=?, plan_until=?, sub_provider=NULL, sub_id=NULL WHERE id=?', b.plan, days ? new Date(Date.now() + days * 864e5).toISOString() : null, id);
      return send(res, 200, { ok: true });
    }
  }
  throw new AppError('Not found.', 404);
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, cfg.baseUrl), p = url.pathname, method = req.method;
  try {
    if (p.startsWith('/api/')) return await api(req, res, url, method);

    if (p === '/healthz') return send(res, 200, 'ok');

    if (p === '/mcp') {
      if (method !== 'POST') return send(res, 405, { error: 'Use POST.' }, { Allow: 'POST' });
      const out = await mcpRequest(req.headers.authorization, await readBody(req));
      return send(res, out.status, out.body, out.status === 401 ? { 'WWW-Authenticate': `Bearer resource_metadata="${cfg.baseUrl}/.well-known/oauth-protected-resource"` } : {});
    }

    // OAuth for MCP clients that sign in (claude.ai custom connectors)
    if (p.startsWith('/.well-known/oauth-protected-resource') && method === 'GET') return send(res, 200, oauth.resourceMetadata());
    if (p.startsWith('/.well-known/oauth-authorization-server') && method === 'GET') return send(res, 200, oauth.metadata());
    if (p === '/oauth/register' && method === 'POST') { rateLimit(req, 30, 'register'); return send(res, 201, oauth.registerClient(await json(req))); }
    if (p === '/oauth/authorize' && method === 'GET') return serveStatic(res, 'consent.html');
    if (p === '/oauth/token' && method === 'POST') {
      try { return send(res, 200, oauth.token(Object.fromEntries(new URLSearchParams(await readBody(req)))), { 'Cache-Control': 'no-store' }); }
      catch (err) { if (!err.oauth) throw err; return send(res, 400, { error: err.oauth, error_description: err.message }); }
    }

    if (p.startsWith('/media/') && (method === 'GET' || method === 'HEAD')) {
      const file = studio.mediaPath(p.slice(7));
      if (!file || !fs.existsSync(file)) return send(res, 404, 'Not found');
      const size = fs.statSync(file).size, range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      let start = 0, end = size - 1;
      if (range && (range[1] || range[2])) {
        if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(Number(range[2]), end); } else start = Math.max(0, size - Number(range[2]));
        if (start > end || start >= size) return send(res, 416, '', { 'Content-Range': `bytes */${size}` });
      }
      res.writeHead(range ? 206 : 200, { 'Content-Type': 'video/mp4', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}), 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
      return method === 'HEAD' ? res.end() : fs.createReadStream(file, { start, end }).pipe(res);
    }

    // Instagram sign-in
    if (p === '/auth/instagram' && method === 'GET') {
      const user = userFromSession(cookie(req, 'gp_session'));
      if (!user) return send(res, 302, '', { Location: '/' });
      return send(res, 302, '', { Location: svc.instagramAuthUrl(sign({ uid: user.id, exp: Date.now() + 10 * 60_000 })) });
    }
    if (p === '/auth/instagram/callback' && method === 'GET') {
      const user = userFromSession(cookie(req, 'gp_session')), state = unsign(url.searchParams.get('state'));
      const code = url.searchParams.get('code');
      if (!user || !state || state.uid !== user.id || !code) return send(res, 302, '', { Location: '/app?ig=failed#connect' });
      try { await svc.connectInstagram(user, code); } catch (err) { console.error('instagram connect:', err.message); return send(res, 302, '', { Location: '/app?ig=failed#connect' }); }
      return send(res, 302, '', { Location: '/app?ig=connected#connect' });
    }

    // Webhooks (each verifies its signature before doing anything)
    if (p === '/webhooks/instagram' && method === 'GET') {
      const q = url.searchParams;
      if (q.get('hub.mode') === 'subscribe' && cfg.meta.verifyToken && safeEqual(q.get('hub.verify_token') || '', cfg.meta.verifyToken)) return send(res, 200, q.get('hub.challenge') || '');
      return send(res, 403, 'Forbidden');
    }
    if (p === '/webhooks/instagram' && method === 'POST') {
      const raw = await readBody(req), sig = String(req.headers['x-hub-signature-256'] || '');
      if (!cfg.meta.appSecret || !safeEqual(sig, 'sha256=' + hmacHex(cfg.meta.appSecret, raw))) return send(res, 403, 'Forbidden');
      send(res, 200, 'ok'); // answer fast, work after
      const body = JSON.parse(raw);
      for (const entry of body.entry || []) for (const ch of entry.changes || []) {
        if (ch.field === 'comments') svc.handleComment(entry.id, ch.value).catch((e) => console.error('comment:', e.message));
      }
      return;
    }
    if (p === '/webhooks/razorpay' && method === 'POST') return send(res, razorpayWebhook(await readBody(req), req.headers['x-razorpay-signature']) ? 200 : 403, 'ok');
    if (p === '/webhooks/stripe' && method === 'POST') return send(res, stripeWebhook(await readBody(req), req.headers['stripe-signature']) ? 200 : 403, 'ok');

    if (method !== 'GET') return send(res, 405, 'Method not allowed');
    if (p === '/') return serveStatic(res, 'index.html');
    if (p === '/app') return userFromSession(cookie(req, 'gp_session')) ? serveStatic(res, 'app.html') : send(res, 302, '', { Location: '/#login' });
    return serveStatic(res, decodeURIComponent(p).replace(/^\/+/, ''));
  } catch (err) {
    if (res.headersSent) return;
    if (err instanceof AppError) return send(res, err.status, { error: err.message });
    console.error(err);
    send(res, 500, { error: 'Something went wrong. Please try again.' });
  }
});

server.listen(cfg.port, () => {
  svc.startScheduler();
  studio.startStudio();
  console.log(`${cfg.appName} is running at ${cfg.baseUrl}`);
  if (!svc.instagramReady()) console.log('Instagram is not configured: demo mode only. See README.md.');
  if (!billingProvider()) console.log('Payments are not configured: upgrades are granted from the Admin page.');
});
