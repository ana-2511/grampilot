// OAuth 2.1 for MCP clients that sign in instead of using a key (e.g. "Add custom connector" in claude.ai):
// dynamic client registration, authorization code with PKCE (S256), refresh tokens. Public clients only.
import crypto from 'node:crypto';
import { cfg, get, run, now, sha } from './core.js';
import { AppError } from './service.js';

const b64 = (n) => crypto.randomBytes(n).toString('base64url');
const inMin = (m) => new Date(Date.now() + m * 60_000).toISOString();

export const metadata = () => ({
  issuer: cfg.baseUrl,
  authorization_endpoint: `${cfg.baseUrl}/oauth/authorize`,
  token_endpoint: `${cfg.baseUrl}/oauth/token`,
  registration_endpoint: `${cfg.baseUrl}/oauth/register`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
});
export const resourceMetadata = () => ({ resource: `${cfg.baseUrl}/mcp`, authorization_servers: [cfg.baseUrl] });

function validRedirect(uri) {
  try {
    const u = new URL(uri);
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname));
  } catch { return false; }
}

export function registerClient(body) {
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 10 || !uris.every(validRedirect)) throw new AppError('redirect_uris must be https URLs.');
  const client = { client_id: 'gpc_' + b64(16), redirect_uris: uris, client_name: String(body.client_name || 'MCP client').slice(0, 80) };
  run('INSERT INTO oauth_clients (client_id, redirect_uris, name, created_at) VALUES (?,?,?,?)', client.client_id, JSON.stringify(uris), client.client_name, now());
  return { ...client, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] };
}

/** Checks an authorization request. Returns the client when everything is in order. */
export function checkRequest(q) {
  const c = get('SELECT * FROM oauth_clients WHERE client_id=?', String(q.client_id || ''));
  if (!c) throw new AppError('This app is not registered. Remove the connector and add it again.');
  if (!JSON.parse(c.redirect_uris).includes(q.redirect_uri)) throw new AppError('The return address does not match this app.');
  if (q.response_type !== 'code' || q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge || '')) {
    throw new AppError('This sign-in request is not valid.');
  }
  return { name: c.name, host: new URL(q.redirect_uri).host };
}

/** The signed-in user pressed Allow. Returns where to send the browser. */
export function approve(user, q) {
  checkRequest(q);
  const code = b64(32);
  run('INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, challenge, expires) VALUES (?,?,?,?,?,?)',
    sha(code), q.client_id, user.id, q.redirect_uri, q.code_challenge, inMin(5));
  const u = new URL(q.redirect_uri);
  u.searchParams.set('code', code);
  if (q.state) u.searchParams.set('state', String(q.state));
  return u.toString();
}

function issue(clientId, userId) {
  const access = 'gpa_' + b64(32), refresh = 'gpr_' + b64(32);
  run('INSERT INTO oauth_tokens (access_hash, refresh_hash, client_id, user_id, expires, created_at) VALUES (?,?,?,?,?,?)',
    sha(access), sha(refresh), clientId, userId, inMin(60), now());
  return { access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: refresh };
}

const fail = (error, description) => Object.assign(new AppError(description, 400), { oauth: error });

export function token(p) {
  if (p.grant_type === 'authorization_code') {
    const row = get('SELECT * FROM oauth_codes WHERE code_hash=?', sha(String(p.code || '')));
    if (row) run('DELETE FROM oauth_codes WHERE code_hash=?', row.code_hash); // single use
    const challenge = crypto.createHash('sha256').update(String(p.code_verifier || '')).digest('base64url');
    if (!row || row.expires < now() || row.client_id !== p.client_id || row.redirect_uri !== p.redirect_uri || row.challenge !== challenge) {
      throw fail('invalid_grant', 'The sign-in code is invalid or has expired.');
    }
    return issue(row.client_id, row.user_id);
  }
  if (p.grant_type === 'refresh_token') {
    const row = get('SELECT * FROM oauth_tokens WHERE refresh_hash=?', sha(String(p.refresh_token || '')));
    if (!row || row.client_id !== p.client_id) throw fail('invalid_grant', 'Please connect again.');
    run('DELETE FROM oauth_tokens WHERE access_hash=?', row.access_hash); // rotate
    return issue(row.client_id, row.user_id);
  }
  throw fail('unsupported_grant_type', 'Unsupported grant type.');
}

export function userFromAccessToken(tok) {
  if (!tok?.startsWith('gpa_')) return null;
  const row = get('SELECT user_id FROM oauth_tokens WHERE access_hash=? AND expires>?', sha(tok), now());
  return row ? get('SELECT * FROM users WHERE id=?', row.user_id) : null;
}
export const listConnections = (user) =>
  get('SELECT COUNT(DISTINCT client_id) n FROM oauth_tokens WHERE user_id=?', user.id).n;
export const disconnectAll = (user) => run('DELETE FROM oauth_tokens WHERE user_id=?', user.id);
