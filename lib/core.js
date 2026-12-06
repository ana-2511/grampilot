// Config, database, auth primitives and plan definitions.
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');

// ---------- config ----------
const envPath = path.join(ROOT, '.env');
if (!fs.existsSync(envPath) && !process.env.APP_SECRET) {
  // First run on your own computer: create a .env with fresh secrets so nothing ships with a default.
  const example = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  fs.writeFileSync(
    envPath,
    example
      .replace('APP_SECRET=', 'APP_SECRET=' + crypto.randomBytes(32).toString('hex'))
      .replace('OWNER_SETUP_CODE=', 'OWNER_SETUP_CODE=' + crypto.randomBytes(9).toString('base64url'))
      .replace('META_VERIFY_TOKEN=', 'META_VERIFY_TOKEN=' + crypto.randomBytes(12).toString('hex'))
  );
  console.log('Created .env with fresh secrets. Your owner setup code is inside it (OWNER_SETUP_CODE).');
}
// On a host the settings arrive as environment variables and there is no .env file.
if (fs.existsSync(envPath)) process.loadEnvFile(envPath); // does not override variables already set in the environment

const e = process.env;
export const cfg = {
  appName: e.APP_NAME || 'GramPilot',
  port: Number(e.PORT || 3000),
  baseUrl: (e.BASE_URL || `http://localhost:${e.PORT || 3000}`).replace(/\/$/, ''),
  secret: e.APP_SECRET || '',
  ownerEmails: (e.OWNER_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
  ownerCode: e.OWNER_SETUP_CODE || '',
  dbPath: e.DB_PATH || path.join(ROOT, 'data', 'grampilot.db'),
  meta: {
    appId: e.META_APP_ID || '',
    appSecret: e.META_APP_SECRET || '',
    configId: e.META_CONFIG_ID || '',
    verifyToken: e.META_VERIFY_TOKEN || '',
    version: e.IG_API_VERSION || 'v27.0',
  },
  anthropicKey: e.ANTHROPIC_API_KEY || '',
  aiModel: e.AI_MODEL || 'claude-haiku-5-5',
  mail: { resendKey: e.RESEND_API_KEY || '', from: e.MAIL_FROM || '' },
  trustProxy: e.TRUST_PROXY === '1',
  ffmpeg: e.FFMPEG_PATH || 'ffmpeg',
  voice: e.VOICE || 'on',
  piper: e.PIPER_PATH || 'piper',
  piperModel: e.PIPER_MODEL || '',
  fontFile: e.FONT_FILE || '',
  stripe: {
    secret: e.STRIPE_SECRET_KEY || '',
    webhookSecret: e.STRIPE_WEBHOOK_SECRET || '',
    prices: { starter: e.STRIPE_PRICE_STARTER || '', pro: e.STRIPE_PRICE_PRO || '' },
  },
  razorpay: {
    keyId: e.RAZORPAY_KEY_ID || '',
    keySecret: e.RAZORPAY_KEY_SECRET || '',
    webhookSecret: e.RAZORPAY_WEBHOOK_SECRET || '',
    plans: { starter: e.RAZORPAY_PLAN_STARTER || '', pro: e.RAZORPAY_PLAN_PRO || '' },
  },
};
if (cfg.secret.length < 32) throw new Error('APP_SECRET in .env must be at least 32 characters.');

// ---------- plans (-1 = unlimited) ----------
// posts = reels created per month, publish = reels published in total, ai = AI generations per month
export const PLANS = {
  free: { name: 'Free', usd: 0, inr: 0, posts: 7, publish: 1, rules: 1, ai: 3, mcp: false, autopilot: false },
  starter: { name: 'Starter', usd: 9, inr: 499, posts: 60, publish: -1, rules: 10, ai: 100, mcp: true, autopilot: true },
  pro: { name: 'Pro', usd: 19, inr: 1299, posts: -1, publish: -1, rules: -1, ai: 1000, mcp: true, autopilot: true },
  owner: { name: 'Owner', usd: 0, inr: 0, posts: -1, publish: -1, rules: -1, ai: -1, mcp: true, autopilot: true },
};

export const now = () => new Date().toISOString();

export function effectivePlan(u) {
  if (u.plan === 'owner') return cfg.ownerEmails.includes(u.email) ? 'owner' : 'free';
  if (!PLANS[u.plan] || u.plan === 'free') return 'free';
  if (u.plan_until && u.plan_until < now()) return 'free';
  return u.plan;
}

// ---------- database ----------
fs.mkdirSync(path.dirname(cfg.dbPath), { recursive: true });
export const db = new DatabaseSync(cfg.dbPath);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, pass TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'free', plan_until TEXT, sub_provider TEXT, sub_id TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_hash TEXT UNIQUE NOT NULL, prefix TEXT NOT NULL, created_at TEXT NOT NULL, last_used TEXT
);
CREATE TABLE IF NOT EXISTS brand (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name TEXT DEFAULT '', website TEXT DEFAULT '', niche TEXT DEFAULT '', voice TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ig_user_id TEXT NOT NULL, ig_alt_id TEXT, username TEXT NOT NULL, token_enc TEXT,
  token_at TEXT, demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'image', media_url TEXT NOT NULL DEFAULT '', caption TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft', scheduled_at TEXT, posted_at TEXT, ig_media_id TEXT, error TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  keyword TEXT NOT NULL, comment_reply TEXT NOT NULL DEFAULT '', dm_text TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1, hits INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS handled_comments (comment_id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS autopilot (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, enabled INTEGER NOT NULL DEFAULT 0, post_min INTEGER NOT NULL DEFAULT 780
);
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trials (ig_user_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_clients (client_id TEXT PRIMARY KEY, redirect_uris TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL, expires TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_tokens (
  access_hash TEXT PRIMARY KEY, refresh_hash TEXT UNIQUE NOT NULL, client_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires TEXT NOT NULL, created_at TEXT NOT NULL
);
`);
// Columns added after the first release. ALTER fails harmlessly when the column is already there.
for (const col of [
  "brand ADD COLUMN offer TEXT DEFAULT ''", "brand ADD COLUMN keyword TEXT DEFAULT 'GUIDE'", "brand ADD COLUMN palette TEXT DEFAULT 'ocean'",
  'posts ADD COLUMN format TEXT', 'posts ADD COLUMN hook TEXT', 'posts ADD COLUMN script TEXT', 'posts ADD COLUMN likes INTEGER', 'posts ADD COLUMN comments INTEGER',
]) { try { db.exec('ALTER TABLE ' + col); } catch { /* exists */ } }

export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

// ---------- crypto ----------
export const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const encKey = crypto.createHash('sha256').update('enc:' + cfg.secret).digest();

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
export function checkPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const a = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
export function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
}
export function decrypt(blob) {
  const [iv, tag, data] = blob.split('.').map((s) => Buffer.from(s, 'base64url'));
  const d = crypto.createDecipheriv('aes-256-gcm', encKey, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}
export function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', cfg.secret).update(body).digest('base64url');
}
export function unsign(token) {
  const [body, mac] = String(token).split('.');
  if (!body || !mac) return null;
  const good = crypto.createHmac('sha256', cfg.secret).update(body).digest('base64url');
  if (!safeEqual(mac, good)) return null;
  const p = JSON.parse(Buffer.from(body, 'base64url').toString());
  return p.exp && p.exp < Date.now() ? null : p;
}
export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
export const hmacHex = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');

// ---------- sessions & api keys ----------
export function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + 30 * 864e5).toISOString();
  run('INSERT INTO sessions (token_hash, user_id, expires) VALUES (?,?,?)', sha(token), userId, expires);
  return token;
}
export function userFromSession(token) {
  if (!token) return null;
  const s = get('SELECT user_id FROM sessions WHERE token_hash=? AND expires>?', sha(token), now());
  return s ? get('SELECT * FROM users WHERE id=?', s.user_id) : null;
}
export const destroySession = (token) => token && run('DELETE FROM sessions WHERE token_hash=?', sha(token));

export function createApiKey(userId) {
  const key = 'gp_' + crypto.randomBytes(24).toString('base64url');
  run('INSERT INTO api_keys (user_id, key_hash, prefix, created_at) VALUES (?,?,?,?)', userId, sha(key), key.slice(0, 9), now());
  return key;
}
export function userFromApiKey(key) {
  if (!key || !key.startsWith('gp_')) return null;
  const k = get('SELECT id, user_id FROM api_keys WHERE key_hash=?', sha(key));
  if (!k) return null;
  run('UPDATE api_keys SET last_used=? WHERE id=?', now(), k.id);
  return get('SELECT * FROM users WHERE id=?', k.user_id);
}

// ---------- password reset ----------
export const mailReady = () => !!(cfg.mail.resendKey && cfg.mail.from);
/** Make a single-use link, valid for one hour. The token sits after the # so it never reaches server logs. */
export function createResetLink(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  run('DELETE FROM password_resets WHERE user_id=? OR expires<?', userId, now());
  run('INSERT INTO password_resets (token_hash, user_id, expires) VALUES (?,?,?)', sha(token), userId, new Date(Date.now() + 3600_000).toISOString());
  return `${cfg.baseUrl}/#reset=${token}`;
}
export function resetPassword(token, password) {
  const row = get('SELECT user_id FROM password_resets WHERE token_hash=? AND expires>?', sha(String(token || '')), now());
  if (!row) return false;
  run('UPDATE users SET pass=? WHERE id=?', hashPassword(password), row.user_id);
  run('DELETE FROM password_resets WHERE user_id=?', row.user_id);
  run('DELETE FROM sessions WHERE user_id=?', row.user_id); // sign out everywhere
  return true;
}
export async function sendMail(to, subject, text) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.mail.resendKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: cfg.mail.from, to: [to], subject, text }),
  });
  if (!r.ok) throw new Error('mail provider answered ' + r.status);
}
