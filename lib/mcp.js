// MCP server (Streamable HTTP, stateless JSON responses). Auth: "Authorization: Bearer gp_..." API key.
// Free for owner accounts, included in paid plans, blocked on the Free plan.
import { cfg, PLANS, effectivePlan, userFromApiKey } from './core.js';
import * as svc from './service.js';
import * as studio from './studio.js';
import { userFromAccessToken } from './oauth.js';

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const str = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });
const obj = (properties = {}, required = []) => ({ type: 'object', properties, required });

const TOOLS = [
  { name: 'get_account', description: 'Show the plan, usage, connected Instagram accounts and brand profile.', inputSchema: obj(),
    run: (u) => ({ ...svc.profile(u), accounts: svc.listAccounts(u), brand: svc.getBrand(u) }) },
  { name: 'analyze_profile', description: 'Start here. Returns the live Instagram profile, recent posts with likes and comments, the brand profile, autopilot state and which reel formats have performed best. Use it to work out the niche and what to post next.',
    inputSchema: obj(), run: (u) => studio.profileSnapshot(u) },
  { name: 'set_brand', description: 'Save the brand profile: niche (a few words), voice, colour theme for videos, and the offer sent by DM when someone comments the keyword.',
    inputSchema: obj({ name: str('Brand name'), website: str('Website URL'), niche: str('Niche in a few words, e.g. "home workouts"'), voice: str('Tone of voice'),
      offer: str('Message with link sent by DM to people who comment the keyword'), keyword: str('Comment keyword, e.g. GUIDE'),
      palette: { type: 'string', enum: Object.keys(studio.PALETTES) } }),
    run: (u, a) => studio.saveBrand(u, a) },
  { name: 'create_reel', description: 'Make one reel video from a script you write: text-on-screen motion video in the brand colours. Creates a draft; the video takes a few seconds to render. Write hooks and points specific to the niche and current trends.',
    inputSchema: obj({ hook: str('Opening line, max 8 words'), points: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5, description: 'On-screen points, max 7 words each' },
      caption: str('Instagram caption with hashtags (the comment call to action is added for you)'),
      format: { type: 'string', enum: ['mistakes', 'myth', 'quick', 'stop', 'beginner', 'checklist', 'truth'] }, scheduled_at: str('ISO 8601 date-time to post at (optional)') }, ['hook', 'points']),
    run: (u, a) => studio.createReel(u, a) },
  { name: 'generate_week', description: 'Let the app write and render 7 reels for the coming week from the brand niche, one per day. Drafts unless autopilot is on.',
    inputSchema: obj(), run: (u) => studio.generateWeek(u) },
  { name: 'set_autopilot', description: 'Switch daily auto-posting on or off and set the posting time. When on, one reel is published every day with no approval step and new weeks are planned automatically. Only switch on after the user has agreed.',
    inputSchema: obj({ enabled: { type: 'boolean' }, post_min: int('Posting time as minutes after midnight UTC, 0-1439') }),
    run: (u, a) => studio.setAutopilot(u, a) },
  { name: 'get_stats', description: 'Post counts by status, DMs sent, comment replies, keyword hits and recent activity.', inputSchema: obj(),
    run: (u) => svc.stats(u) },
  { name: 'list_posts', description: 'List posts, optionally filtered by status.',
    inputSchema: obj({ status: { type: 'string', enum: ['draft', 'scheduled', 'posted', 'failed'] } }),
    run: (u, a) => svc.listPosts(u, a.status) },
  { name: 'create_post', description: 'Create a draft post. It is NOT published until approve_post is called.',
    inputSchema: obj({ caption: str('Caption text, up to 2,200 characters'), media_url: str('Public https link to the image or video'),
      kind: { type: 'string', enum: ['image', 'reel'] }, scheduled_at: str('ISO 8601 date-time to post at (optional)') }, ['caption']),
    run: (u, a) => svc.createPost(u, a) },
  { name: 'update_post', description: 'Edit a draft or scheduled post.',
    inputSchema: obj({ id: int('Post id'), caption: str('New caption'), media_url: str('New media link'), kind: { type: 'string', enum: ['image', 'reel'] }, scheduled_at: str('New ISO 8601 date-time') }, ['id']),
    run: (u, { id, ...a }) => svc.updatePost(u, id, a) },
  { name: 'approve_post', description: 'Approve a post for publishing to Instagram at its scheduled time (or right away if none). Only call after the user has confirmed.',
    inputSchema: obj({ id: int('Post id'), scheduled_at: str('ISO 8601 date-time (optional)') }, ['id']),
    run: (u, a) => svc.approvePost(u, a.id, a.scheduled_at) },
  { name: 'unapprove_post', description: 'Move an approved post back to draft so it will not publish.', inputSchema: obj({ id: int('Post id') }, ['id']),
    run: (u, a) => svc.unapprovePost(u, a.id) },
  { name: 'delete_post', description: 'Delete a post from the queue.', inputSchema: obj({ id: int('Post id') }, ['id']),
    run: (u, a) => (svc.deletePost(u, a.id), { deleted: true }) },
  { name: 'generate_caption', description: 'Write an Instagram caption in the brand voice.', inputSchema: obj({ topic: str('What the post is about') }, ['topic']),
    run: (u, a) => svc.generateCaption(u, a.topic) },
  { name: 'list_rules', description: 'List comment-to-DM automation rules.', inputSchema: obj(), run: (u) => svc.listRules(u) },
  { name: 'create_rule', description: 'When someone comments the keyword, reply publicly and/or send them a DM.',
    inputSchema: obj({ keyword: str('Trigger word, e.g. GUIDE'), comment_reply: str('Public reply to the comment'), dm_text: str('Private message to send') }, ['keyword']),
    run: (u, a) => svc.createRule(u, a) },
  { name: 'set_rule_active', description: 'Turn a rule on or off.', inputSchema: obj({ id: int('Rule id'), active: { type: 'boolean' } }, ['id', 'active']),
    run: (u, a) => svc.setRuleActive(u, a.id, a.active) },
  { name: 'delete_rule', description: 'Delete an automation rule.', inputSchema: obj({ id: int('Rule id') }, ['id']),
    run: (u, a) => (svc.deleteRule(u, a.id), { deleted: true }) },
  { name: 'test_comment', description: 'Dry run: check which rule a comment would trigger. Sends nothing.', inputSchema: obj({ text: str('Comment text') }, ['text']),
    run: (u, a) => svc.testComment(u, a.text) },
];

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function handle(msg, user) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg?.id, -32600, 'Invalid request');
  if (msg.id === undefined) return null; // notification
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  switch (msg.method) {
    case 'initialize': {
      const wanted = msg.params?.protocolVersion;
      return ok({
        protocolVersion: VERSIONS.includes(wanted) ? wanted : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: cfg.appName.toLowerCase(), version: '1.0.0' },
        instructions: `${cfg.appName} manages an Instagram content queue and comment-to-DM automations. Begin with analyze_profile. Write reels with create_reel (the app renders the video) or generate_week. Posts are drafts until approve_post is called or autopilot is on; confirm with the user before approving or switching autopilot on.`,
      });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS.map(({ run, ...t }) => t) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === msg.params?.name);
      if (!tool) return rpcError(msg.id, -32602, `Unknown tool: ${msg.params?.name}`);
      try {
        const out = await tool.run(user, msg.params.arguments || {});
        return ok({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] });
      } catch (err) {
        if (!(err instanceof svc.AppError)) console.error('mcp tool error:', err);
        return ok({ content: [{ type: 'text', text: err instanceof svc.AppError ? err.message : 'Something went wrong on the server.' }], isError: true });
      }
    }
    default: return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

/** Returns { status, body } for the HTTP layer. */
export async function mcpRequest(authHeader, rawBody) {
  const key = /^Bearer\s+(\S+)$/i.exec(authHeader || '')?.[1];
  const user = userFromApiKey(key) || userFromAccessToken(key);
  if (!user) return { status: 401, body: rpcError(null, -32001, 'Sign in, or use an API key from the dashboard under Connect.') };
  if (!PLANS[effectivePlan(user)].mcp) {
    return { status: 403, body: rpcError(null, -32002, `MCP access is part of the paid plans. Upgrade at ${cfg.baseUrl}/app#billing`) };
  }
  let msg;
  try { msg = JSON.parse(rawBody); } catch { return { status: 400, body: rpcError(null, -32700, 'Parse error') }; }
  if (Array.isArray(msg)) {
    const out = (await Promise.all(msg.map((m) => handle(m, user)))).filter(Boolean);
    return out.length ? { status: 200, body: out } : { status: 202, body: null };
  }
  const out = await handle(msg, user);
  return out ? { status: 200, body: out } : { status: 202, body: null };
}
