// Business logic shared by the web dashboard (REST) and the MCP server.
import { cfg, PLANS, all, get, run, now, effectivePlan, encrypt, decrypt } from './core.js';

export class AppError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const need = (cond, msg, status = 400) => { if (!cond) throw new AppError(msg, status); };
const monthStart = () => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function log(userId, type, detail) {
  run('INSERT INTO events (user_id, type, detail, created_at) VALUES (?,?,?,?)', userId, type, String(detail).slice(0, 500), now());
}

// ---------- plan & usage ----------
export function usage(user) {
  const since = monthStart();
  return {
    posts: get('SELECT COUNT(*) n FROM posts WHERE user_id=? AND created_at>=?', user.id, since).n,
    rules: get('SELECT COUNT(*) n FROM rules WHERE user_id=?', user.id).n,
    ai: get("SELECT COUNT(*) n FROM events WHERE user_id=? AND type='ai' AND created_at>=?", user.id, since).n,
    published: get("SELECT COUNT(*) n FROM posts WHERE user_id=? AND status IN ('scheduled','publishing','posted')", user.id).n,
  };
}
export function profile(user) {
  const plan = effectivePlan(user);
  return { id: user.id, email: user.email, plan, limits: PLANS[plan], usage: usage(user), isOwner: plan === 'owner' };
}
export function checkLimit(user, what) {
  const plan = PLANS[effectivePlan(user)];
  const limit = plan[what];
  if (limit !== -1 && usage(user)[what] >= limit) {
    const label = { posts: 'reels this month', rules: 'comment-to-DM rules', ai: 'AI generations this month' }[what];
    throw new AppError(`Your ${plan.name} plan allows ${limit} ${label}. Upgrade to add more.`, 402);
  }
}

// ---------- brand ----------
const BRAND_COLS = 'name, website, niche, voice, offer, keyword, palette';
export function getBrand(user) {
  return get(`SELECT ${BRAND_COLS} FROM brand WHERE user_id=?`, user.id) || { name: '', website: '', niche: '', voice: '', offer: '', keyword: 'GUIDE', palette: 'ocean' };
}
export function setBrand(user, b) {
  const c = (v, n = 500) => String(v ?? '').trim().slice(0, n);
  const keyword = c(b.keyword, 20).toUpperCase().replace(/[^\p{L}\p{N}]/gu, '') || 'GUIDE';
  need(keyword.length >= 2, 'The comment keyword needs at least 2 letters.');
  run(`INSERT INTO brand (user_id, name, website, niche, voice, offer, keyword, palette) VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET name=excluded.name, website=excluded.website, niche=excluded.niche, voice=excluded.voice,
         offer=excluded.offer, keyword=excluded.keyword, palette=excluded.palette`,
    user.id, c(b.name, 80), c(b.website), c(b.niche, 60), c(b.voice, 200), c(b.offer, 900), keyword, c(b.palette, 20) || 'ocean');
  return getBrand(user);
}

// ---------- Instagram API (Meta "Unified login": Facebook Login for Business, calls on graph.facebook.com) ----------
const GRAPH = () => `https://graph.facebook.com/${cfg.meta.version}`;
export async function ig(path, { method = 'GET', params = {}, token } = {}) {
  const url = new URL(`${GRAPH()}/${path}`);
  const opt = { method, headers: { Authorization: `Bearer ${token}` } };
  if (method === 'GET') for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  else { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(params); }
  const r = await fetch(url, opt);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || `Instagram API error ${r.status}`);
  return j;
}

const redirectUri = () => `${cfg.baseUrl}/auth/instagram/callback`;
export const instagramReady = () => !!(cfg.meta.appId && cfg.meta.appSecret && cfg.meta.configId);

export function instagramAuthUrl(state) {
  need(instagramReady(), 'Instagram is not configured yet. Add META_APP_ID, META_APP_SECRET and META_CONFIG_ID.', 503);
  const u = new URL('https://www.facebook.com/dialog/oauth');
  u.search = new URLSearchParams({ client_id: cfg.meta.appId, config_id: cfg.meta.configId, redirect_uri: redirectUri(), response_type: 'code', override_default_response_type: 'true', prompt: 'login', state });
  return u.toString();
}

export async function connectInstagram(user, code) {
  const ex = new URL(`${GRAPH()}/oauth/access_token`);
  ex.search = new URLSearchParams({ client_id: cfg.meta.appId, client_secret: cfg.meta.appSecret, redirect_uri: redirectUri(), code });
  const r = await fetch(ex);
  const tok = await r.json().catch(() => ({}));
  need(r.ok && tok.access_token, tok.error?.message || 'Instagram sign-in failed.', 502);
  const token = tok.access_token;
  // The token belongs to the business, so ask which Instagram accounts were shared with the app.
  const list = await ig('me/assigned_instagram_accounts', { params: { fields: 'id,username' }, token });
  const acc = (list.data || [])[0];
  need(acc?.id, 'No Instagram account was shared. Connect again and tick your Instagram professional account.', 400);
  const igId = String(acc.id);
  run('DELETE FROM accounts WHERE user_id=? AND (ig_user_id=? OR demo=1)', user.id, igId);
  run('INSERT INTO accounts (user_id, ig_user_id, ig_alt_id, username, token_enc, token_at, demo, created_at) VALUES (?,?,?,?,?,?,0,?)',
    user.id, igId, '', acc.username, encrypt(token), now(), now());
  log(user.id, 'account', `Connected @${acc.username}`);
  // Meta only sends comment notifications for accounts that are subscribed one by one.
  try { await ig(`${igId}/subscribed_apps`, { method: 'POST', params: { subscribed_fields: 'comments' }, token }); }
  catch (err) { log(user.id, 'error', `Comment replies are not active yet for @${acc.username}: ${err.message}`); }
}

export function connectDemo(user) {
  if (get('SELECT id FROM accounts WHERE user_id=?', user.id)) throw new AppError('An account is already connected.');
  run('INSERT INTO accounts (user_id, ig_user_id, username, demo, created_at) VALUES (?,?,?,1,?)', user.id, 'demo-' + user.id, 'demo_account', now());
  log(user.id, 'account', 'Connected demo account (nothing is sent to Instagram)');
}
export const mainAccount = (userId) => get('SELECT * FROM accounts WHERE user_id=? ORDER BY demo ASC LIMIT 1', userId);
export const accountToken = (acc) => decrypt(acc.token_enc);
export const listAccounts = (user) => all('SELECT id, username, demo, created_at FROM accounts WHERE user_id=?', user.id);
export function removeAccount(user, id) {
  run('DELETE FROM accounts WHERE id=? AND user_id=?', id, user.id);
}

async function publishToInstagram(acc, post) {
  if (acc.demo) { await sleep(200); return 'demo_' + Date.now(); }
  const token = decrypt(acc.token_enc);
  const body = { caption: post.caption };
  if (post.kind === 'reel') { body.media_type = 'REELS'; body.video_url = post.media_url; } else body.image_url = post.media_url;
  const container = await ig(`${acc.ig_user_id}/media`, { method: 'POST', params: body, token });
  for (let i = 0; i < 40; i++) { // reels take a while to process
    const s = await ig(container.id, { params: { fields: 'status_code' }, token });
    if (s.status_code === 'FINISHED') break;
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error('Instagram could not process this media. Check the file URL and format.');
    await sleep(5000);
  }
  const pub = await ig(`${acc.ig_user_id}/media_publish`, { method: 'POST', params: { creation_id: container.id }, token });
  return pub.id;
}

// ---------- posts ----------
export const POST_COLS = "id, kind, media_url, caption, status, scheduled_at, posted_at, ig_media_id, error, created_at, format, hook, likes, comments, (script IS NOT NULL AND media_url='') AS rendering";
const ownPost = (user, id) => {
  const p = get('SELECT * FROM posts WHERE id=? AND user_id=?', id, user.id);
  need(p, 'Post not found.', 404);
  return p;
};
function cleanPost(input, base = {}) {
  const p = { ...base };
  if (input.kind !== undefined) { need(['image', 'reel'].includes(input.kind), 'kind must be "image" or "reel".'); p.kind = input.kind; }
  if (input.caption !== undefined) { p.caption = String(input.caption); need(p.caption.length <= 2200, 'Instagram captions are limited to 2,200 characters.'); }
  if (input.media_url !== undefined) {
    p.media_url = String(input.media_url).trim();
    need(!p.media_url || /^https?:\/\/\S+$/i.test(p.media_url), 'media_url must be a public http(s) link to the image or video.');
  }
  if (input.scheduled_at !== undefined) {
    if (!input.scheduled_at) p.scheduled_at = null;
    else { const d = new Date(input.scheduled_at); need(!isNaN(d), 'scheduled_at is not a valid date.'); p.scheduled_at = d.toISOString(); }
  }
  return p;
}
export const onDeletePost = []; // hooks, e.g. remove the rendered video file
export function listPosts(user, status) {
  return status
    ? all(`SELECT ${POST_COLS} FROM posts WHERE user_id=? AND status=? ORDER BY COALESCE(scheduled_at, created_at) DESC LIMIT 200`, user.id, status)
    : all(`SELECT ${POST_COLS} FROM posts WHERE user_id=? ORDER BY COALESCE(scheduled_at, created_at) DESC LIMIT 200`, user.id);
}
export function createPost(user, input) {
  checkLimit(user, 'posts');
  const p = cleanPost(input, { kind: 'image', caption: '', media_url: '', scheduled_at: null });
  const r = run('INSERT INTO posts (user_id, kind, media_url, caption, scheduled_at, created_at) VALUES (?,?,?,?,?,?)',
    user.id, p.kind, p.media_url, p.caption, p.scheduled_at, now());
  return get(`SELECT ${POST_COLS} FROM posts WHERE id=?`, r.lastInsertRowid);
}
export function updatePost(user, id, input) {
  const cur = ownPost(user, id);
  need(cur.status !== 'posted' && cur.status !== 'publishing', 'A published post can no longer be edited.');
  const p = cleanPost(input, cur);
  run("UPDATE posts SET kind=?, media_url=?, caption=?, scheduled_at=?, error=NULL, status=CASE WHEN status='failed' THEN 'draft' ELSE status END WHERE id=?",
    p.kind, p.media_url, p.caption, p.scheduled_at, id);
  return get(`SELECT ${POST_COLS} FROM posts WHERE id=?`, id);
}
export function deletePost(user, id) {
  const p = ownPost(user, id);
  need(p.status !== 'publishing', 'This post is being published right now.');
  onDeletePost.forEach((fn) => fn(p));
  run('DELETE FROM posts WHERE id=?', id);
}
/** Approve a post. It goes out at its scheduled time, or within a minute when none is set. Nothing posts without this. */
export function approvePost(user, id, scheduledAt) {
  let p = ownPost(user, id);
  need(['draft', 'failed', 'scheduled'].includes(p.status), `This post is already ${p.status}.`);
  if (scheduledAt !== undefined) p = { ...p, ...cleanPost({ scheduled_at: scheduledAt }) };
  need(p.media_url, p.script ? 'This reel is still being made. Try again in a moment.' : 'Add a media link before approving. Instagram needs an image or video.');
  const acc = mainAccount(user.id);
  need(acc, 'Connect an Instagram account first.');
  const plan = PLANS[effectivePlan(user)];
  if (plan.publish !== -1 && p.status !== 'scheduled') {
    const tried = !acc.demo && get('SELECT user_id FROM trials WHERE ig_user_id=?', acc.ig_user_id);
    if (usage(user).published >= plan.publish || (tried && tried.user_id !== user.id)) {
      throw new AppError(`The ${plan.name} plan includes ${plan.publish} reel on one Instagram account, and it has been used. Upgrade to keep posting.`, 402);
    }
  }
  run("UPDATE posts SET status='scheduled', scheduled_at=?, error=NULL WHERE id=?", p.scheduled_at || now(), id);
  if (!p.scheduled_at || p.scheduled_at <= now()) setImmediate(tick); // due already: don't wait for the next tick
  return get(`SELECT ${POST_COLS} FROM posts WHERE id=?`, id);
}
export function unapprovePost(user, id) {
  const p = ownPost(user, id);
  need(p.status === 'scheduled', 'Only an approved post can be moved back to draft.');
  run("UPDATE posts SET status='draft' WHERE id=?", id);
  return get(`SELECT ${POST_COLS} FROM posts WHERE id=?`, id);
}

async function publishPost(post) {
  // Claim the row first so two ticks can never publish the same post twice.
  if (run("UPDATE posts SET status='publishing' WHERE id=? AND status='scheduled'", post.id).changes !== 1) return;
  try {
    const acc = mainAccount(post.user_id);
    if (!acc) throw new Error('No Instagram account is connected.');
    const mediaId = await publishToInstagram(acc, post);
    if (!acc.demo) run('INSERT OR IGNORE INTO trials (ig_user_id, user_id) VALUES (?,?)', acc.ig_user_id, post.user_id);
    run("UPDATE posts SET status='posted', posted_at=?, ig_media_id=?, account_id=? WHERE id=?", now(), mediaId, acc.id, post.id);
    log(post.user_id, 'post', `Published to @${acc.username}${acc.demo ? ' (demo)' : ''}: ${post.caption.slice(0, 80)}`);
  } catch (err) {
    run("UPDATE posts SET status='failed', error=? WHERE id=?", err.message.slice(0, 300), post.id);
    log(post.user_id, 'error', `Post failed: ${err.message}`);
  }
}

// ---------- comment-to-DM rules ----------
const RULE_COLS = 'id, keyword, comment_reply, dm_text, active, hits, created_at';
export const listRules = (user) => all(`SELECT ${RULE_COLS} FROM rules WHERE user_id=? ORDER BY id DESC`, user.id);
export function createRule(user, input) {
  checkLimit(user, 'rules');
  const keyword = String(input.keyword || '').trim().toLowerCase();
  const reply = String(input.comment_reply || '').trim(), dm = String(input.dm_text || '').trim();
  need(keyword.length >= 2 && keyword.length <= 40, 'Keyword must be 2 to 40 characters.');
  need(reply || dm, 'Add a public reply, a DM message, or both.');
  need(reply.length <= 300 && dm.length <= 1000, 'Reply is limited to 300 characters and the DM to 1,000.');
  need(!get('SELECT id FROM rules WHERE user_id=? AND keyword=?', user.id, keyword), `You already have a rule for "${keyword}".`);
  const r = run('INSERT INTO rules (user_id, keyword, comment_reply, dm_text, created_at) VALUES (?,?,?,?,?)', user.id, keyword, reply, dm, now());
  return get(`SELECT ${RULE_COLS} FROM rules WHERE id=?`, r.lastInsertRowid);
}
export function setRuleActive(user, id, active) {
  need(run('UPDATE rules SET active=? WHERE id=? AND user_id=?', active ? 1 : 0, id, user.id).changes, 'Rule not found.', 404);
  return get(`SELECT ${RULE_COLS} FROM rules WHERE id=?`, id);
}
export function deleteRule(user, id) {
  need(run('DELETE FROM rules WHERE id=? AND user_id=?', id, user.id).changes, 'Rule not found.', 404);
}
function matchRule(userId, text) {
  const words = String(text).toLowerCase();
  return all('SELECT * FROM rules WHERE user_id=? AND active=1', userId)
    .find((r) => new RegExp(`(^|[^\\p{L}\\p{N}])${r.keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(words));
}
/** Dry run: which rule a comment would trigger. Sends nothing. */
export function testComment(user, text) {
  const r = matchRule(user.id, text);
  return r ? { matched: true, keyword: r.keyword, comment_reply: r.comment_reply, dm_text: r.dm_text } : { matched: false };
}

/** Called from the Instagram webhook for each new comment. */
export async function handleComment(igAccountId, c) {
  const acc = get('SELECT * FROM accounts WHERE demo=0 AND (ig_user_id=? OR ig_alt_id=?)', String(igAccountId), String(igAccountId));
  c = c ? { ...c, id: c.id || c.comment_id } : c; // Meta sends the comment's id under either name
  if (!acc || !c?.id || !c.text) return;
  const fromId = String(c.from?.id || '');
  if ((fromId && (fromId === acc.ig_user_id || fromId === acc.ig_alt_id)) || c.from?.username === acc.username) return; // never answer ourselves
  if (run('INSERT OR IGNORE INTO handled_comments (comment_id, created_at) VALUES (?,?)', String(c.id), now()).changes !== 1) return;
  const rule = matchRule(acc.user_id, c.text);
  if (!rule) return;
  const token = decrypt(acc.token_enc), who = c.from?.username ? '@' + c.from.username : 'a commenter';
  run('UPDATE rules SET hits=hits+1 WHERE id=?', rule.id);
  try {
    if (rule.comment_reply) {
      await ig(`${c.id}/replies`, { method: 'POST', params: { message: rule.comment_reply }, token });
      log(acc.user_id, 'reply', `Replied to ${who} on "${rule.keyword}"`);
    }
    if (rule.dm_text) {
      await ig(`${acc.ig_user_id}/messages`, { method: 'POST', params: { recipient: { comment_id: c.id }, message: { text: rule.dm_text } }, token });
      log(acc.user_id, 'dm', `Sent DM to ${who} for "${rule.keyword}"`);
    }
  } catch (err) { log(acc.user_id, 'error', `Auto-reply for "${rule.keyword}" failed: ${err.message}`); }
}

// ---------- AI captions ----------
export async function generateCaption(user, topic) {
  topic = String(topic || '').trim().slice(0, 500);
  need(topic, 'Tell me what the post is about.');
  checkLimit(user, 'ai');
  const b = getBrand(user);
  let caption, source = 'template';
  if (cfg.anthropicKey) {
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': cfg.anthropicKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({
          model: cfg.aiModel, max_tokens: 500,
          system: 'You write Instagram captions for small businesses. Reply with the caption only: a strong first line, 2-4 short lines of value, one call to action, then 5-8 relevant hashtags. No preamble, no quotation marks.',
          messages: [{ role: 'user', content: `Brand: ${b.name || 'n/a'}
Niche: ${b.niche || 'n/a'}
Voice: ${b.voice || 'friendly and clear'}

Write a caption for a post about: ${topic}` }],
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error?.message || 'AI error ' + r.status);
      caption = (j.content || []).filter((x) => x.type === 'text').map((x) => x.text).join('').trim();
      if (caption) source = 'ai';
    } catch (err) { console.error('caption:', err.message); } // fall back to the template below
  }
  if (!caption) {
    const tag = (s) => '#' + s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const tags = [...new Set([b.niche, b.name, ...topic.split(/\s+/).filter((w) => w.length > 4).slice(0, 3)].filter(Boolean).map(tag))].filter((t) => t.length > 1);
    caption = `${topic.charAt(0).toUpperCase() + topic.slice(1)}

Here is what most people miss, and how ${b.name || 'we'} can help.

Save this for later and comment "${b.keyword || 'INFO'}" to get the details in your DMs.

${tags.join(' ')}`;
  }
  log(user.id, 'ai', `Caption: ${topic.slice(0, 80)}`);
  return { caption, source };
}

// ---------- stats ----------
export function stats(user) {
  const counts = Object.fromEntries(all('SELECT status, COUNT(*) n FROM posts WHERE user_id=? GROUP BY status', user.id).map((r) => [r.status, r.n]));
  const ev = (t) => get('SELECT COUNT(*) n FROM events WHERE user_id=? AND type=?', user.id, t).n;
  return {
    posts: { draft: counts.draft || 0, scheduled: (counts.scheduled || 0) + (counts.publishing || 0), posted: counts.posted || 0, failed: counts.failed || 0 },
    dms_sent: ev('dm'), comment_replies: ev('reply'),
    keyword_hits: get('SELECT COALESCE(SUM(hits),0) n FROM rules WHERE user_id=?', user.id).n,
    recent: all('SELECT type, detail, created_at FROM events WHERE user_id=? ORDER BY id DESC LIMIT 15', user.id),
  };
}

// ---------- scheduler ----------
let ticking = false;
export async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    for (const p of all("SELECT * FROM posts WHERE status='scheduled' AND media_url<>'' AND scheduled_at<=? ORDER BY scheduled_at LIMIT 10", now())) await publishPost(p);
  } catch (err) { console.error('scheduler:', err.message); }
  ticking = false;
}
export function startScheduler() {
  // Anything left "publishing" by a crash may or may not have gone out; mark it failed so a person decides.
  run("UPDATE posts SET status='failed', error='The server restarted while publishing. Check Instagram before retrying.' WHERE status='publishing'");
  setInterval(tick, 20_000).unref();
  tick();
}
