// The studio: writes reel scripts for a niche, renders them as on-brand videos with ffmpeg,
// plans a week, runs the daily autopilot, and learns from how past reels performed.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cfg, PLANS, all, get, run, now, effectivePlan } from './core.js';
import * as svc from './service.js';
import { blobs, bubbles, card } from './art.js';

const { AppError } = svc;
const DATA = path.dirname(cfg.dbPath);
const MEDIA = path.join(DATA, 'media');
const WORK = path.join(DATA, 'render');
fs.mkdirSync(MEDIA, { recursive: true });
fs.mkdirSync(WORK, { recursive: true });

// [background top, background bottom, accent, text]. A dark text colour makes it a light "glass" theme.
export const PALETTES = {
  ocean: ['#2447f9', '#0b1a5e', '#3ee6e0', '#ffffff'],
  sky: ['#cfe8ff', '#f4f9ff', '#2f6bff', '#0e1b3d'],
  sunset: ['#ff5a3c', '#7a1250', '#ffd166', '#ffffff'],
  blush: ['#ffd9e4', '#fff4ee', '#ff4f7b', '#3a1030'],
  forest: ['#0f9d6b', '#0a3b2e', '#c6f432', '#ffffff'],
  grape: ['#7b3ff2', '#2a0f66', '#ff8ad8', '#ffffff'],
  ink: ['#2a3040', '#05060a', '#ffcf33', '#ffffff'],
  candy: ['#ff4f9a', '#ff8a3c', '#fff3b0', '#ffffff'],
  mint: ['#d4f7e7', '#f3fffa', '#0f9d6b', '#0b2e22'],
};

// ---------- script ideas ----------
const FORMATS = {
  mistakes: { label: 'MISTAKES', hook: (n) => `3 ${n} mistakes that cost you results`, points: ['Copying what everyone else does', 'Chasing quick fixes over basics', 'Quitting before it compounds'] },
  myth: { label: 'MYTH VS FACT', hook: (n) => `The biggest ${n} myth`, points: ['Myth: you need more time', 'Fact: you need a simple system', 'Start small. Repeat daily.'] },
  quick: { label: 'QUICK WINS', hook: (n) => `3 ${n} wins in 5 minutes`, points: ['Pick one tiny action', 'Do it before noon', 'Track it for 7 days'] },
  stop: { label: 'STOP THIS', hook: (n) => `Stop doing this in ${n}`, points: ['Stop waiting for perfect', 'Stop comparing day 1 to year 5', 'Start with what you have'] },
  beginner: { label: 'START HERE', hook: (n) => `New to ${n}? Start here`, points: ['Learn one basic really well', 'Follow one person, not fifty', 'Practise 10 minutes a day'] },
  checklist: { label: 'CHECKLIST', hook: (n) => `Your weekly ${n} checklist`, points: ['One clear goal for the week', 'One habit you can keep', 'One number you track'] },
  truth: { label: 'REAL TALK', hook: (n) => `What nobody tells you about ${n}`, points: ['It is slower than it looks', 'Consistency beats talent', 'The basics never stop working'] },
};
const clean = (s, n) => String(s ?? '').replace(/\p{Extended_Pictographic}|[\u200d\ufe0f]/gu, '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Average engagement per reel format, best first. Only formats with real numbers appear. */
export function formatScores(user) {
  return all(`SELECT format, ROUND(AVG(COALESCE(likes,0) + 3*COALESCE(comments,0)), 1) AS score, COUNT(*) AS reels
              FROM posts WHERE user_id=? AND status='posted' AND format IS NOT NULL AND likes IS NOT NULL
              GROUP BY format ORDER BY score DESC`, user.id);
}

function templateIdeas(brand, scores) {
  const rank = scores.map((s) => s.format);
  const order = Object.keys(FORMATS).sort((a, b) => (rank.indexOf(a) + 1 || 99) - (rank.indexOf(b) + 1 || 99));
  return order.map((format) => ({ format, hook: FORMATS[format].hook(brand.niche), points: FORMATS[format].points, caption: '' }));
}

async function aiIdeas(brand, scores, count) {
  const learned = scores.length ? `\nHow my past reels performed (higher is better): ${scores.map((s) => `${s.format}=${s.score}`).join(', ')}. Make more of what works.` : '';
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': cfg.anthropicKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: cfg.aiModel, max_tokens: 2500,
      system: 'You are an Instagram growth strategist who writes short text-on-screen reels. Reply with a JSON array only, no prose.',
      messages: [{ role: 'user', content: `Brand: ${brand.name || 'n/a'}\nNiche: ${brand.niche}\nVoice: ${brand.voice || 'clear and friendly'}${learned}\n
Write ${count} reels for the coming week, each a different angle that is currently popular in this niche. Each item:
{"format": one of ${JSON.stringify(Object.keys(FORMATS))}, "hook": "max 8 words, specific to the niche", "points": ["3 items, max 7 words each, concrete and useful"], "caption": "2-3 short lines plus 5 hashtags, no call to action"}` }],
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || 'AI error ' + r.status);
  const text = (j.content || []).filter((x) => x.type === 'text').map((x) => x.text).join('');
  const arr = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));
  const ideas = arr.map(normalizeIdea).filter(Boolean);
  if (ideas.length < 3) throw new Error('AI returned too few usable ideas');
  return ideas;
}

function normalizeIdea(i) {
  const hook = clean(i?.hook, 90);
  const points = (Array.isArray(i?.points) ? i.points : []).map((p) => clean(p, 70)).filter(Boolean).slice(0, 5);
  if (hook.length < 3 || !points.length) return null;
  return { format: FORMATS[i.format] ? i.format : 'quick', hook, points, caption: String(i.caption ?? '').trim().slice(0, 1800) };
}

function buildCaption(idea, brand) {
  const tags = [...new Set([brand.niche, brand.name].filter(Boolean).map((s) => '#' + s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')))].filter((t) => t.length > 2);
  const body = idea.caption || `${idea.hook}.\n\n${idea.points.map((p, n) => `${n + 1}. ${p}`).join('\n')}\n\n${tags.join(' ')}`;
  const cta = brand.offer ? `Comment "${brand.keyword}" and I'll send it to you by DM.` : 'Follow for more like this.';
  return `${body}\n\n${cta}`.slice(0, 2200);
}

// ---------- rendering ----------
let fontReady = null;
function prepareFont() {
  if (fontReady !== null) return fontReady;
  const target = path.join(WORK, 'font.ttf');
  const candidates = [cfg.fontFile, 'C:/Windows/Fonts/seguibl.ttf', 'C:/Windows/Fonts/arialbd.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf',
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf'].filter(Boolean);
  const found = candidates.find((f) => fs.existsSync(f));
  if (found) fs.copyFileSync(found, target); // local working copy so ffmpeg gets a path with no drive colon
  return (fontReady = !!found);
}

function wrap(text, maxChars) {
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && (line + ' ' + word).length > maxChars) { lines.push(line); line = word; } else line = line ? line + ' ' + word : word;
  }
  if (line) lines.push(line);
  return lines;
}

function ffmpeg(args, cwd) {
  return new Promise((resolve, reject) => {
    const p = spawn(cfg.ffmpeg, args, { cwd, windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-1500); });
    p.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? 'ffmpeg is not installed on the server, so videos cannot be made.' : e.message)));
    p.on('close', (code, signal) => {
      if (code === 0) return resolve();
      const last = err.split('\n').filter(Boolean).pop();
      reject(new Error('Video rendering failed: ' + (last || (signal ? `ffmpeg was stopped by the system (${signal}), usually because the server ran out of memory` : `ffmpeg exit code ${code}`))));
    });
  });
}

// ---------- voice ----------
// Free text-to-speech: Piper (open source, runs on the server) when installed, Windows' built-in voice on a
// Windows computer, otherwise no voice. Each scene is spoken separately so the pictures can follow the audio.
let voiceEngine = null;
function detectVoice() {
  if (voiceEngine) return voiceEngine;
  if (cfg.voice === 'off') return (voiceEngine = 'none');
  if (cfg.piperModel && fs.existsSync(cfg.piperModel) && !spawnSync(cfg.piper, ['--help'], { windowsHide: true }).error) return (voiceEngine = 'piper');
  return (voiceEngine = process.platform === 'win32' ? 'sapi' : 'none');
}
function runProcess(cmd, args, { cwd, input } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-600); });
    p.stdout.resume();
    p.on('error', reject);
    p.on('close', (code, signal) => (code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} ${signal || 'exit ' + code}: ${err.trim().split('\n').pop() || ''}`))));
    p.stdin.on('error', () => {});
    p.stdin.end(input ?? '');
  });
}
const SAPI_SCRIPT = `Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.Rate = 1
$i = 0
foreach ($t in (Get-Content -Raw -Encoding UTF8 say.json | ConvertFrom-Json)) { $s.SetOutputToWaveFile((Join-Path (Get-Location) "v$i.wav")); $s.Speak([string]$t); $i++ }
$s.Dispose()`;

/** Seconds of audio in a WAV file, read from its header. */
function wavSeconds(file) {
  const b = fs.readFileSync(file);
  let byteRate = 0;
  for (let o = 12; o + 8 <= b.length;) {
    const id = b.toString('ascii', o, o + 4), size = b.readUInt32LE(o + 4);
    if (id === 'fmt ') byteRate = b.readUInt32LE(o + 16);
    if (id === 'data') return byteRate ? Math.min(size, b.length - o - 8) / byteRate : 0;
    o += 8 + size + (size % 2);
  }
  return 0;
}

/** Speak each line into dir/v0.wav, v1.wav… Returns the length of each in seconds, or null when there is no voice. */
async function speak(lines, dir) {
  const engine = detectVoice();
  if (engine === 'none') return null;
  try {
    if (engine === 'piper') {
      for (const [i, line] of lines.entries()) await runProcess(cfg.piper, ['--model', cfg.piperModel, '--output_file', `v${i}.wav`], { cwd: dir, input: line + '\n' });
    } else {
      fs.writeFileSync(path.join(dir, 'say.json'), JSON.stringify(lines));
      await runProcess('powershell', ['-NoProfile', '-NonInteractive', '-Command', '-'], { cwd: dir, input: SAPI_SCRIPT + '\n' });
    }
    // Voices pad their clips with silence; cut it so the gaps between lines are ours to choose.
    const cut = 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse';
    await ffmpeg(['-y', '-v', 'error', ...lines.flatMap((_, i) => ['-i', `v${i}.wav`]),
      ...lines.flatMap((_, i) => ['-map', `${i}:a`, '-af', cut, '-ar', '44100', `t${i}.wav`])], dir);
    const secs = lines.map((_, i) => wavSeconds(path.join(dir, `t${i}.wav`)));
    if (secs.some((s) => !(s > 0.1))) throw new Error('empty audio');
    return secs;
  } catch (err) {
    console.error('voice:', err.message); // carry on without a voice rather than lose the reel
    return null;
  }
}

/** Words grouped two or three at a time, the way reel captions pop up while someone talks. */
function chunkWords(text) {
  const chunks = [];
  let cur = [];
  for (const w of text.toUpperCase().split(' ').filter(Boolean)) {
    if (cur.length && (cur.length >= 3 || (cur.join(' ') + ' ' + w).length > 13)) { chunks.push(cur.join(' ')); cur = []; }
    cur.push(w);
  }
  if (cur.length) chunks.push(cur.join(' '));
  return chunks;
}

const CHORDS = [[220, 261.63, 329.63, 440], [196, 246.94, 293.66, 392], [174.61, 220, 261.63, 349.23], [146.83, 220, 293.66, 369.99]];
/** A music bed: a random track from data/music if the owner added any, otherwise a soft synthesised pad. */
function musicInput(total, seed) {
  const dir = path.join(DATA, 'music');
  const tracks = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.(mp3|m4a|wav|ogg)$/i.test(f)) : [];
  if (tracks.length) return ['-stream_loop', '-1', '-i', path.join(dir, tracks[seed % tracks.length])];
  const c = CHORDS[seed % CHORDS.length];
  const tone = `0.2*(${c.map((f, i) => `${i === 3 ? 0.5 : 1}*sin(2*PI*${f}*t)`).join('+')})*(0.65+0.35*sin(2*PI*0.2*t))`;
  return ['-f', 'lavfi', '-i', `aevalsrc='${tone}':s=44100:d=${total}`];
}

/** Artwork is the same for every reel of a theme, so draw each piece once and keep it. */
const ART = path.join(WORK, 'art');
function art(name, draw) {
  fs.mkdirSync(ART, { recursive: true });
  const file = path.join(ART, name + '.png');
  if (!fs.existsSync(file)) { draw(file + '.tmp'); fs.renameSync(file + '.tmp', file); }
  return '../art/' + name + '.png';
}

/** Render a 1080x1920 reel: layered glass artwork, voiceover, captions timed to the voice, music bed. Returns the media file name. */
async function renderOnce({ hook, points, label, cta, handle, palette }) {
  if (!prepareFont()) throw new Error('No bold font found on the server. Set FONT_FILE in .env.');
  const names = Object.keys(PALETTES), pal = PALETTES[palette] ? palette : 'ocean';
  const [h0, h1, hAccent, hInk] = PALETTES[pal], light = hInk !== '#ffffff';
  const [c0, c1, accent, ink] = [h0, h1, hAccent, hInk].map((c) => '0x' + c.slice(1));
  const DARK = '0x121020', shadow = light ? 'black@0' : 'black@0.35';
  const id = crypto.randomBytes(16).toString('hex');
  const dir = path.join(WORK, id);
  fs.mkdirSync(dir);
  try {
    const said = cta.replace(/"/g, '');
    const scenes = [{ kind: 'hook', text: hook, say: hook, secs: 2.8 },
      ...points.map((p, i) => ({ kind: 'point', text: p, say: p, secs: 2.3, num: i + 1 })),
      { kind: 'cta', text: said, say: /^comment/i.test(said) ? `${said}, and I will send it to you.` : `${said}.`, secs: 2.6 }];
    const voice = await speak(scenes.map((s) => s.say), dir);
    const LEAD = 0.25; // a breath of silence before each line
    if (voice) scenes.forEach((s, i) => { s.voice = voice[i]; s.secs = Math.max(1.5, LEAD + voice[i] + 0.35); });
    const total = +scenes.reduce((n, s) => n + s.secs, 0).toFixed(2);

    // ----- pictures: gradient, drifting clouds and bubbles, one glass card per scene -----
    const still = (file) => ['-i', file]; // one frame each; overlay keeps showing it, which costs almost no memory
    const args = ['-y', '-v', 'error',
      '-f', 'lavfi', '-i', `gradients=s=1080x1920:c0=${c0}:c1=${c1}:x0=0:y0=0:c2=${c0}:x1=1080:y1=1920:nb_colors=3:speed=0.012:r=30:d=${total}`,
      '-f', 'lavfi', '-i', `color=c=${accent}:s=1080x10:r=30:d=${total}`,
      ...still(art(`${pal}_blobs`, (f) => blobs(f, hAccent, light))), ...still(art(`${pal}_bubbles`, (f) => bubbles(f, light)))];
    const graph = [
      `[0:v][2:v]overlay=x='-160+70*sin(t/2.6)':y='-190+90*cos(t/3.4)':eval=frame[l0]`,
      `[l0][3:v]overlay=x='-110-50*sin(t/3.1)':y='-140+70*sin(t/2.2)':eval=frame[l1]`];
    let t = 0;
    scenes.forEach((s, n) => {
      s.a = t; s.b = t + s.secs; t = s.b;
      args.push(...still(art(`${pal}_${s.kind}_${s.num || 0}_${points.length}`, (f) => card(f, s.kind, { accent: hAccent, light, step: s.num, steps: points.length }))));
      const a = s.a.toFixed(2);
      graph.push(`[l${n + 1}][${4 + n}:v]overlay=x=0:y='540+110*pow(1-min(1,max(0,t-${a})/0.3),3)':enable='between(t,${a},${s.b.toFixed(2)})':eval=frame[l${n + 2}]`);
    });

    // ----- words -----
    const draw = [`drawbox=x=0:y=150:w=1080:h=10:color=${light ? DARK : 'white'}@0.16:t=fill`]; // progress track
    const text = (file, content, opts) => { fs.writeFileSync(path.join(dir, file), content); draw.push(`drawtext=fontfile=../font.ttf:textfile=${file}:expansion=none:${opts}`); };
    text('label.txt', label, `fontsize=46:fontcolor=${accent}:box=1:boxcolor=${accent}@0.16:boxborderw=22:x=(w-text_w)/2:y=262`);
    if (handle) text('handle.txt', '@' + handle, `fontsize=42:fontcolor=${ink}@0.8:x=(w-text_w)/2:y=h-260`);
    scenes.forEach((s, n) => {
      const on = (x, y) => `enable='between(t,${x.toFixed(2)},${y.toFixed(2)})'`;
      if (s.num) text(`n${n}.txt`, String(s.num), `fontsize=92:fontcolor=${light ? 'white' : DARK}:x=(w-text_w)/2:y=650-text_h/2:${on(s.a + 0.12, s.b)}`);
      // Captions: each group of words appears while it is being said.
      const chunks = chunkWords(s.text), weight = chunks.map((c) => c.length + 2), sum = weight.reduce((x, y) => x + y, 0);
      const talk = s.voice ?? s.secs - LEAD - 0.2;
      const [y, room, max] = s.kind === 'cta' ? [885, 680, 96] : s.kind === 'point' ? [1000, 800, 140] : [950, 800, 140];
      let at = s.a + (s.voice ? LEAD : 0.1);
      chunks.forEach((chunk, i) => {
        const end = i === chunks.length - 1 ? s.b : at + (talk * weight[i]) / sum;
        const size = Math.min(max, Math.floor(room / (0.64 * chunk.length)));
        const start = at.toFixed(2), colour = s.kind === 'cta' ? DARK : /\d/.test(chunk) ? accent : ink;
        text(`s${n}_${i}.txt`, chunk, `fontsize=${size}:fontcolor=${colour}:shadowcolor=${s.kind === 'cta' ? 'black@0' : shadow}:shadowx=0:shadowy=6:` +
          `x=(w-text_w)/2:y='${y}-text_h/2+34*max(0,1-(t-${start})/0.14)':alpha='min(1,(t-${start})/0.1)':${on(at, end)}`);
        at = end;
      });
    });
    graph.push(`[l${scenes.length + 1}]${draw.join(',')}[bg]`, `[bg][1:v]overlay=x='-w+W*t/${total}':y=150:eval=frame[v]`);

    // ----- sound -----
    const firstVoice = 4 + scenes.length;
    scenes.forEach((_, i) => { if (voice) args.push('-i', `t${i}.wav`); });
    const seed = names.indexOf(pal) + hook.length;
    args.push(...musicInput(total, seed));
    const music = firstVoice + (voice ? scenes.length : 0);
    const fmt = 'aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo';
    const bed = `[${music}:a]${fmt},lowpass=f=1100,volume=${voice ? 0.22 : 0.35},afade=t=in:d=0.6,afade=t=out:st=${Math.max(0, total - 0.9).toFixed(2)}:d=0.9,atrim=0:${total}`;
    if (voice) {
      scenes.forEach((s, i) => graph.push(`[${firstVoice + i}:a]${fmt},adelay=${LEAD * 1000}:all=1,apad=whole_dur=${s.secs.toFixed(3)},atrim=0:${s.secs.toFixed(3)}[a${i}]`));
      graph.push(`${scenes.map((_, i) => `[a${i}]`).join('')}concat=n=${scenes.length}:v=0:a=1,volume=1.25[say]`, `${bed}[bed]`, '[say][bed]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.9[a]');
    } else graph.push(`${bed}[a]`);
    args.push('-filter_complex', graph.join(';'), '-map', '[v]', '-map', '[a]', '-t', String(total),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-r', '30',
      '-threads', '2', '-filter_threads', '1', '-x264-params', 'rc-lookahead=10:ref=1:bframes=0', // keep memory low on small servers
      '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-movflags', '+faststart', 'out.mp4');
    await ffmpeg(args, dir);
    fs.renameSync(path.join(dir, 'out.mp4'), path.join(MEDIA, id + '.mp4'));
    return id + '.mp4';
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const renderReel = renderOnce;

export function mediaPath(name) {
  return /^[a-f0-9]{32}\.mp4$/.test(name) ? path.join(MEDIA, name) : null;
}
svc.onDeletePost.push((post) => {
  const name = post.media_url?.startsWith(cfg.baseUrl + '/media/') && post.media_url.split('/').pop();
  const file = name && mediaPath(name);
  if (file) fs.rmSync(file, { force: true });
});

// One render at a time keeps a small server responsive.
const queue = [];
let rendering = false;
async function work() {
  if (rendering) return;
  rendering = true;
  while (queue.length) {
    const id = queue.shift();
    const post = get("SELECT * FROM posts WHERE id=? AND script IS NOT NULL AND media_url=''", id);
    if (!post) continue;
    try {
      const user = { id: post.user_id }, brand = svc.getBrand(user), acc = svc.mainAccount(post.user_id);
      const file = await renderReel({ ...JSON.parse(post.script), handle: acc && !acc.demo ? acc.username : clean(brand.name, 24).replace(/\s+/g, '').toLowerCase(), palette: brand.palette });
      run('UPDATE posts SET media_url=?, error=NULL WHERE id=?', `${cfg.baseUrl}/media/${file}`, id);
    } catch (err) {
      console.error('render:', err.message);
      run("UPDATE posts SET error=?, script=NULL, status=CASE WHEN status='scheduled' THEN 'failed' ELSE status END WHERE id=?", err.message.slice(0, 300), id);
    }
  }
  rendering = false;
  svc.tick(); // publish anything that was only waiting for its video
}
const enqueue = (id) => { queue.push(id); setImmediate(work); };

// ---------- creating reels ----------
function insertReel(user, brand, idea, scheduledAt, status) {
  svc.checkLimit(user, 'posts');
  const script = { hook: idea.hook, points: idea.points, label: FORMATS[idea.format].label, cta: brand.offer ? `Comment "${brand.keyword}"` : 'Follow for more' };
  const r = run('INSERT INTO posts (user_id, kind, caption, status, scheduled_at, format, hook, script, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    user.id, 'reel', buildCaption(idea, brand), status, scheduledAt, idea.format, idea.hook, JSON.stringify(script), now());
  enqueue(r.lastInsertRowid);
  return r.lastInsertRowid;
}

/** Keep one comment-to-DM rule in step with the brand's offer, so every reel's call to action works. */
function syncLeadRule(user, brand) {
  if (!brand.offer) return;
  const kw = brand.keyword.toLowerCase();
  const rule = get('SELECT id FROM rules WHERE user_id=? AND keyword=?', user.id, kw);
  if (rule) run('UPDATE rules SET dm_text=? WHERE id=?', brand.offer, rule.id);
  else { try { svc.createRule(user, { keyword: kw, comment_reply: 'Sent! Check your DMs.', dm_text: brand.offer }); } catch { /* plan limit reached: keep existing rules */ } }
}
export function saveBrand(user, input) {
  if (input.palette !== undefined && !PALETTES[input.palette]) throw new AppError('Unknown colour theme.');
  const brand = svc.setBrand(user, { ...svc.getBrand(user), ...input });
  syncLeadRule(user, brand);
  return brand;
}

/** Make one reel from a script the caller wrote (the dashboard form or an AI assistant through MCP). */
export function createReel(user, input) {
  const idea = normalizeIdea({ ...input, format: input.format || 'quick' });
  if (!idea) throw new AppError('A reel needs a hook and at least one point.');
  let when = null;
  if (input.scheduled_at) { const d = new Date(input.scheduled_at); if (isNaN(d)) throw new AppError('scheduled_at is not a valid date.'); when = d.toISOString(); }
  const id = insertReel(user, svc.getBrand(user), idea, when, 'draft');
  return get(`SELECT ${svc.POST_COLS} FROM posts WHERE id=?`, id);
}

export function getAutopilot(user) {
  const a = get('SELECT enabled, post_min FROM autopilot WHERE user_id=?', user.id) || { enabled: 0, post_min: 780 };
  const allowed = PLANS[effectivePlan(user)].autopilot;
  return { enabled: !!a.enabled && allowed, post_min: a.post_min, allowed };
}

function nextSlots(user, postMin, count) {
  const last = get("SELECT MAX(scheduled_at) m FROM posts WHERE user_id=? AND status IN ('draft','scheduled') AND scheduled_at>?", user.id, now()).m;
  const d = new Date(last || Date.now() + 10 * 60_000);
  const slot = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, postMin));
  if (slot <= d) slot.setUTCDate(slot.getUTCDate() + 1);
  return Array.from({ length: count }, (_, i) => new Date(slot.getTime() + i * 864e5).toISOString());
}

/** Write and render a week of reels, one per day at the chosen time. With autopilot on they are approved already. */
export async function generateWeek(user, { auto = false } = {}) {
  const brand = svc.getBrand(user);
  if (!brand.niche) throw new AppError('Tell us your niche first, so the reels are about the right thing.');
  svc.checkLimit(user, 'ai');
  svc.checkLimit(user, 'posts');
  const scores = formatScores(user);
  let ideas, source = 'template';
  if (cfg.anthropicKey) {
    try { ideas = await aiIdeas(brand, scores, 7); source = 'ai'; } catch (err) { console.error('ideas:', err.message); }
  }
  ideas ||= templateIdeas(brand, scores);
  syncLeadRule(user, brand);
  const pilot = getAutopilot(user);
  const status = (auto || pilot.enabled) && svc.mainAccount(user.id) ? 'scheduled' : 'draft';
  const slots = nextSlots(user, pilot.post_min, 7);
  const ids = [];
  for (const [n, idea] of ideas.slice(0, 7).entries()) {
    try { ids.push(insertReel(user, brand, idea, slots[n], status)); } catch (err) { if (!ids.length) throw err; break; } // plan limit: keep what fits
  }
  svc.log(user.id, 'ai', `Planned ${ids.length} reels for "${brand.niche}"${source === 'ai' ? '' : ' (starter scripts)'}`);
  return { created: ids.length, source, approved: status === 'scheduled' };
}

export function setAutopilot(user, input) {
  const cur = getAutopilot(user);
  const enabled = input.enabled === undefined ? cur.enabled : !!input.enabled;
  const postMin = input.post_min === undefined ? cur.post_min : Math.floor(Number(input.post_min));
  if (!(postMin >= 0 && postMin < 1440)) throw new AppError('Choose a valid posting time.');
  if (enabled && !cur.allowed) throw new AppError('Daily autopilot is part of the paid plans. Upgrade to switch it on.', 402);
  if (enabled && !svc.mainAccount(user.id)) throw new AppError('Connect an Instagram account first.');
  run(`INSERT INTO autopilot (user_id, enabled, post_min) VALUES (?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled, post_min=excluded.post_min`, user.id, enabled ? 1 : 0, postMin);
  if (enabled && !cur.enabled) {
    // Turning it on is the approval: reels already planned go out on their day.
    run("UPDATE posts SET status='scheduled' WHERE user_id=? AND status='draft' AND script IS NOT NULL AND scheduled_at>?", user.id, now());
    svc.log(user.id, 'autopilot', 'Autopilot switched on: one reel a day, no approval needed');
    setImmediate(autopilotTick);
  } else if (!enabled && cur.enabled) {
    run("UPDATE posts SET status='draft' WHERE user_id=? AND status='scheduled' AND script IS NOT NULL", user.id);
    svc.log(user.id, 'autopilot', 'Autopilot switched off: planned reels moved back to drafts');
  }
  return getAutopilot(user);
}

let piloting = false;
async function autopilotTick() {
  if (piloting) return;
  piloting = true;
  for (const row of all('SELECT u.* FROM autopilot a JOIN users u ON u.id=a.user_id WHERE a.enabled=1')) {
    try {
      if (!PLANS[effectivePlan(row)].autopilot || !svc.mainAccount(row.id)) continue;
      const upcoming = get("SELECT COUNT(*) n FROM posts WHERE user_id=? AND status='scheduled' AND scheduled_at>?", row.id, now()).n;
      if (upcoming < 2) await generateWeek(row, { auto: true });
    } catch (err) { svc.log(row.id, 'error', 'Autopilot could not plan the next week: ' + err.message); }
  }
  piloting = false;
}

// ---------- learning from results ----------
async function refreshInsights() {
  const since = new Date(Date.now() - 21 * 864e5).toISOString();
  for (const p of all("SELECT p.id, p.ig_media_id, a.token_enc FROM posts p JOIN accounts a ON a.id=p.account_id WHERE p.status='posted' AND a.demo=0 AND p.posted_at>?", since)) {
    try {
      const m = await svc.ig(p.ig_media_id, { params: { fields: 'like_count,comments_count' }, token: svc.accountToken({ token_enc: p.token_enc }) });
      run('UPDATE posts SET likes=?, comments=? WHERE id=?', m.like_count ?? 0, m.comments_count ?? 0, p.id);
    } catch { /* media deleted or access lost: skip */ }
  }
}

/** What an assistant needs to act as a strategist: the live profile, recent posts and what has worked. */
export async function profileSnapshot(user) {
  const acc = svc.mainAccount(user.id), base = { brand: svc.getBrand(user), autopilot: getAutopilot(user), format_scores: formatScores(user) };
  if (!acc) return { ...base, instagram: null, note: 'No Instagram account is connected yet.' };
  if (acc.demo) return { ...base, instagram: { username: acc.username, demo: true }, note: 'Demo account: no live profile data. Plan from the brand profile.' };
  const token = svc.accountToken(acc);
  const [me, media] = await Promise.all([
    svc.ig(acc.ig_user_id, { params: { fields: 'username,biography,followers_count,follows_count,media_count' }, token }),
    svc.ig(`${acc.ig_user_id}/media`, { params: { fields: 'caption,media_type,like_count,comments_count,timestamp', limit: 20 }, token }),
  ]);
  return { ...base, instagram: me, recent_posts: (media.data || []).map((m) => ({ ...m, caption: String(m.caption || '').slice(0, 300) })) };
}

/** Render a throwaway reel at startup so a missing ffmpeg or font shows up in the log, not in a customer's week. */
async function selfTest() {
  try {
    const file = await renderReel({ hook: 'Start-up check', points: ['Video rendering works'], label: 'CHECK', cta: 'Ready', handle: 'check', palette: 'ocean' });
    fs.rmSync(path.join(MEDIA, file), { force: true });
    console.log(`Video rendering: OK (voice: ${{ piper: 'Piper', sapi: 'Windows built-in', none: 'off, reels have music only' }[detectVoice()]})`);
  } catch (err) { console.error('Video rendering: NOT WORKING. ' + err.message); }
}

export function startStudio() {
  fs.rmSync(ART, { recursive: true, force: true }); // redraw artwork after an update
  selfTest();
  for (const p of all("SELECT id FROM posts WHERE script IS NOT NULL AND media_url='' AND status IN ('draft','scheduled')")) enqueue(p.id);
  setInterval(() => autopilotTick().catch(() => {}), 30 * 60_000).unref();
  setInterval(() => refreshInsights().catch(() => {}), 6 * 3600_000).unref();
  autopilotTick();
}
