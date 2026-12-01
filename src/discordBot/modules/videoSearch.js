// /video's search side: prompt -> a pool of short-video candidates -> a few random picks to try.
// Researched 2026-11-28 (reports/Video search command for Avy.md, gitignored). Free sources only:
//   0. TikTok's own search (tiktokSearch.js, 2026-12-01): 12 relevance-ranked TikToks with likes and shares.
//      Needs the logged-in cookie in env ttwid; after two refusals in a row it sits out for 30 min.
//   1. Yahoo Video (Bing's video index): TikToks with view counts, a few X posts, lots of YouTube.
//      Two requests: past week + all time.
//   2. tikwm keyword -> hashtag -> videos: direct TikTok mp4s, fresh when the meme has its own new tag.
//   3. You.com keyless search (100/day): more TikTok links when 0-2 come up short.
//   4. yt-dlp flat YouTube search: last resort (no player request, ~80MB).
// Then the best TikToks without stats get real likes/shares from tnktok, so the ranking can tell bangers from filler.
// Instagram has no free search left, and FxTwitter's search is switched off (only health-checked here).
// None of this was tested from Koyeb's datacenter IP, so every source logs what it got: check /clog.
const { execFile } = require('child_process');
const ytdlp = require('./ytdlp.js');
const { tikwmSlot } = require('./downloadAny.js');
const tiktokSearch = require('./tiktokSearch.js');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
const DAY = 864e5;
const MAX_SECONDS = 180; // longer than this is an explainer, not a clip
const enc = encodeURIComponent;
const log = (...a) => console.log('[video]', ...a);

// ---------- text helpers ----------
const canon = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\u200b-\u200f\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim();
const squash = (s) => canon(s).replace(/[^\p{L}\p{N}]/gu, '');
const words = (q) => canon(q).split(' ').map(squash).filter((w) => w.length >= 3);
// LIMC titles are explainer headlines ("The 2011 Jupiter Incident Is Terrifying"), so trim them to the meme
function memeQuery(title) {
  let q = canon(title).replace(/…|\.{3,}/g, ' ').replace(/[?!"“”]/g, '').replace(/\s*-\s*part\s*\d+$/, '').trim();
  for (let prev; prev !== q;) {
    prev = q;
    q = q.replace(/^(the|what if it|what if|why|how|state of)\s+/, '').replace(/\s+(is terrifying|is back|has become a meme|explained|is everywhere|is taking over)$/, '').trim();
  }
  return q;
}

// ---------- ages straight from post ids (no extra request) ----------
function ageOf(platform, id) {
  try {
    if (platform === 'tiktok') return (Date.now() - Number(BigInt(id) >> 32n) * 1000) / DAY;
    if (platform === 'x') return (Date.now() - Number((BigInt(id) >> 22n) + 1288834974657n)) / DAY;
  } catch { /* not a numeric id */ }
  return null;
}

// one url -> a candidate, or null for sites /video can't post
function fromUrl(url, extra = {}) {
  let m;
  if ((m = url.match(/tiktok\.com\/@([\w.-]+)\/video\/(\d{15,20})/))) {
    return { platform: 'tiktok', id: m[2], author: m[1], url: `https://www.tiktok.com/@${m[1]}/video/${m[2]}`, ageDays: ageOf('tiktok', m[2]), ...extra };
  }
  if ((m = url.match(/(?:x|twitter)\.com\/(\w{1,15})\/status\/(\d{10,20})/))) {
    return { platform: 'x', id: m[2], author: m[1], url: `https://x.com/${m[1]}/status/${m[2]}`, ageDays: ageOf('x', m[2]), ...extra };
  }
  if ((m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/)|youtu\.be\/)([\w-]{11})/))) {
    return { platform: 'youtube', id: m[1], url: /\/shorts\//.test(url) ? `https://www.youtube.com/shorts/${m[1]}` : `https://youtu.be/${m[1]}`, ageDays: null, ...extra };
  }
  return null;
}

// ---------- http: node fetch, then curl if cloudflare challenges node (seen on 9GAG, maybe Koyeb) ----------
const CHALLENGE = /just a moment|attention required|captcha|unusual traffic|are you a robot|verify you are human/i;
const looksBlocked = (status, text) => [403, 429, 503].includes(status) || CHALLENGE.test(String(text).match(/<title[^>]*>([^<]*)/i)?.[1] || '');
let curlMissing = false;

function curl(url, { method = 'GET', body, headers = {} } = {}) {
  const args = ['-s', '-L', '-m', '20', '-A', UA, '-X', method, '-w', '\n%{http_code}'];
  for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
  if (body) args.push('--data-raw', body);
  return new Promise((done, fail) => execFile('curl', [...args, url], { maxBuffer: 8 << 20, windowsHide: true }, (err, out = '') => {
    if (err) return fail(err);
    const cut = out.lastIndexOf('\n');
    done({ status: Number(out.slice(cut + 1)), text: out.slice(0, cut) });
  }));
}

async function get(url, opts = {}) {
  const headers = { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', ...opts.headers };
  let res;
  try {
    const r = await fetch(url, { method: opts.method || 'GET', body: opts.body, headers, signal: AbortSignal.timeout(15000) });
    res = { status: r.status, text: await r.text(), via: 'fetch' };
  } catch (e) {
    res = { status: 0, text: String(e.cause?.code || e.message), via: 'fetch' };
  }
  if (res.status && !looksBlocked(res.status, res.text)) return res;
  if (curlMissing) return { ...res, blocked: true };
  try {
    const c = await curl(url, { ...opts, headers: { 'Accept-Language': headers['Accept-Language'], ...opts.headers } });
    return { ...c, via: `curl (fetch got ${res.status})`, blocked: looksBlocked(c.status, c.text) };
  } catch (e) {
    if (e.code === 'ENOENT') { curlMissing = true; log('curl is not installed here, fetch only'); }
    return { ...res, blocked: true };
  }
}

// ---------- 1. Yahoo Video ----------
const unhtml = (s) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
const seconds = (d) => (d ? d.split(':').reduce((n, p) => n * 60 + Number(p), 0) : null);
const MULT = { '': 1, K: 1e3, M: 1e6, B: 1e9 };
// tiktok descriptions go "summary #tags Name(@handle). sound name. caption": name and sound say nothing
// about the clip ("__flora.np" + sound "P a r b a t" matched "P=NP"), so cut them out
const captionOnly = (d) => d.replace(/\S*\(@[\w.]+\)\.\s+(?:.*?\.(?:\s|$))?/, ' ').trim();
const viewCount = (s) => { const m = String(s || '').replace(/,/g, '').match(/^([\d.]+)([KMB]?)$/i); return m ? Math.round(m[1] * MULT[m[2].toUpperCase()]) : null; };

async function yahooOnce(q, age) {
  const url = `https://video.search.yahoo.com/search/video?p=${enc(q + ' tiktok')}${age ? '&vage=' + age : ''}`;
  const r = await get(url, { headers: { Accept: 'text/html,application/xhtml+xml' } });
  if (r.blocked || r.status !== 200) throw new Error(`yahoo ${r.status} ${r.blocked ? 'blocked ' : ''}via ${r.via}`);
  const out = [];
  for (const tile of r.text.split(/<li class="tile/).slice(1)) {
    const ref = tile.match(/data-referenceurl="([^"]+)"/)?.[1];
    if (!ref) continue;
    const c = fromUrl(unhtml(ref), {
      title: unhtml(tile.match(/tile-title[^>]*>([\s\S]*?)<\/p>/)?.[1] || ''),
      desc: captionOnly(unhtml(tile.match(/tile-description[^>]*>([\s\S]*?)<\/p>/)?.[1] || '')), // the post's real caption + hashtags
      duration: seconds(tile.match(/>(\d{1,2}:\d{2}(?::\d{2})?)</)?.[1]),
      views: viewCount(tile.match(/>([\d.,]+[KMB]?) views</i)?.[1]),
      via: age ? `yahoo ${age}` : 'yahoo',
    });
    if (c) out.push(c);
  }
  const n = (p) => out.filter((c) => c.platform === p).length;
  log(`yahoo${age ? ' ' + age : ''}: ${r.status} via ${r.via}, tiktok ${n('tiktok')} x ${n('x')} youtube ${n('youtube')}, ${out.filter((c) => c.views != null).length} with views`);
  return out;
}

// past week for what's new, all time for the big ones; gather merges the dupes
async function yahoo(q) {
  const [week, any] = await Promise.allSettled([yahooOnce(q, 'week'), yahooOnce(q, null)]);
  if (week.status === 'rejected' && any.status === 'rejected') throw week.reason;
  for (const s of [week, any]) if (s.status === 'rejected') log('yahoo half failed:', s.reason?.message);
  return [...(week.value || []), ...(any.value || [])];
}

// ---------- 2. tikwm hashtag chain ----------
// Koyeb's IP got 403s from all of tikwm on 2026-11-28 (fetch and curl), so after a block leave it alone a while
let tikwmDownUntil = 0;
const tikwmDown = () => Date.now() < tikwmDownUntil;

async function tikwm(path, body) {
  await tikwmSlot();
  const r = await get('https://www.tikwm.com/api/' + path, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  if (r.blocked) {
    tikwmDownUntil = Date.now() + 30 * 60e3;
    throw new Error(`tikwm ${path} ${r.status} blocked via ${r.via}, skipping tikwm for 30 min`);
  }
  const j = JSON.parse(r.text);
  if (j.code !== 0) throw new Error(`tikwm ${path} code ${j.code} ${j.msg || ''}`);
  return { data: j.data, via: r.via };
}

// a tag named exactly like the prompt wins; then a new tag (19-digit id = snowflake, created in the
// last 60 days) sharing a word; broad old tags like #meme only when every word is in them
function pickHashtag(list, q) {
  const want = squash(q);
  const ws = words(q);
  const tagAge = (id) => (String(id).length >= 19 ? ageOf('tiktok', id) : Infinity);
  const exact = list.find((c) => squash(c.cha_name) === want);
  if (exact) return exact;
  const fresh = list.filter((c) => tagAge(c.id) <= 60 && ws.some((w) => squash(c.cha_name).includes(w)));
  if (fresh.length) return fresh.sort((a, b) => b.view_count - a.view_count)[0];
  return list.find((c) => ws.length && ws.every((w) => squash(c.cha_name).includes(w))) || null;
}

async function tikwmChain(q) {
  if (tikwmDown()) { log('tikwm: skipped (blocked recently)'); return []; }
  const s = await tikwm('challenge/search', `keywords=${enc(q)}&count=10&cursor=0`);
  const tag = pickHashtag(s.data?.challenge_list || [], q);
  if (!tag) {
    log(`tikwm: ${s.via}, no hashtag fits (${(s.data?.challenge_list || []).map((c) => '#' + c.cha_name).join(' ') || 'none'})`);
    return [];
  }
  const p = await tikwm('challenge/posts', `challenge_id=${tag.id}&count=20&cursor=0`);
  const vids = (p.data?.videos || []).filter((v) => !v.is_ad && !v.images?.length && v.play && v.duration > 0 && v.duration <= MAX_SECONDS);
  log(`tikwm: ${p.via}, #${tag.cha_name} -> ${p.data?.videos?.length || 0} posts, ${vids.length} usable`);
  return vids.map((v) => ({
    platform: 'tiktok',
    id: v.video_id,
    author: v.author?.unique_id,
    url: `https://www.tiktok.com/@${v.author?.unique_id}/video/${v.video_id}`,
    title: v.title || '',
    duration: v.duration,
    ageDays: (Date.now() / 1000 - v.create_time) / 86400,
    views: v.play_count ?? null,
    play: v.play, // direct mp4, signed: expires after some hours
    size: v.size,
    tagged: true, // relevant by construction
    via: 'tikwm',
  }));
}

// ---------- 3. You.com keyless (MCP over http, no key, 100/day per IP) ----------
const YOU_DAILY_CAP = 50; // Koyeb's shared IP may share that 100 with other tenants
let you = { day: '', used: 0 };

async function youSearch(q) {
  const today = new Date().toISOString().slice(0, 10);
  if (you.day !== today) you = { day: today, used: 0 };
  if (you.used >= YOU_DAILY_CAP) { log('you.com: daily cap reached, skipped'); return []; }
  you.used++;
  const EP = 'https://api.you.com/mcp/free';
  let sid = null;
  let id = 0;
  const rpc = async (method, params, notify = false) => {
    const r = await fetch(EP, {
      method: 'POST',
      signal: AbortSignal.timeout(20000),
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(sid ? { 'mcp-session-id': sid } : {}) },
      body: JSON.stringify(notify ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id: ++id, method, params }),
    });
    sid = r.headers.get('mcp-session-id') || sid;
    const text = await r.text();
    if (!r.ok && r.status !== 202) throw new Error(`you.com ${method} ${r.status} ${text.slice(0, 120)}`);
    // the reply is server-sent events: one json per "data:" line, the one with "result" is ours
    for (const line of text.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const j = JSON.parse(line.slice(5));
      if (j.error) throw new Error(`you.com ${method}: ${j.error.message}`);
      if (j.result) return j.result;
    }
    return text.startsWith('{') ? JSON.parse(text).result : null;
  };
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'avy', version: '1' } });
  await rpc('notifications/initialized', {}, true);
  const res = await rpc('tools/call', { name: 'you-search', arguments: { query: `site:tiktok.com ${q}`, count: 20, safesearch: 'strict' } });
  const web = JSON.parse(res?.content?.[0]?.text || '{}').results?.web || [];
  const out = web.map((w) => fromUrl(w.url, { title: w.title || '', duration: null, via: 'you' })).filter((c) => c?.platform === 'tiktok');
  log(`you.com: ${web.length} results, ${out.length} tiktoks (${you.used}/${YOU_DAILY_CAP} today)`);
  return out;
}

// ---------- 4. YouTube via yt-dlp flat search ----------
async function youtubeSearch(q) {
  const j = JSON.parse(await ytdlp.run(['--flat-playlist', '-J', `ytsearch10:${q}`], { needMB: 120 }));
  const out = (j.entries || []).map((e) => fromUrl(e.url || `https://youtu.be/${e.id}`, { title: e.title || '', duration: e.duration || null, author: e.channel || e.uploader, via: 'yt-dlp' })).filter(Boolean);
  log(`yt-dlp: ${out.length} youtube results`);
  return out;
}

// ---------- X: FxTwitter search is off (503) since before 2026-11-24; log the day it comes back ----------
let xCheckedAt = 0;
function checkXSearch(q) {
  if (Date.now() - xCheckedAt < 6 * 3600e3) return;
  xCheckedAt = Date.now();
  fetch(`https://api.fxtwitter.com/2/search?q=${enc(q)}`, { headers: { 'User-Agent': 'avy-video' }, signal: AbortSignal.timeout(15000) })
    .then((r) => log(r.status === 503 ? 'fxtwitter search still off (503)' : `fxtwitter search answered ${r.status}: x search might be back, wire it in!`))
    .catch((e) => log('fxtwitter search check failed:', e.message));
}

// ---------- tnktok stats: likes / comments / shares for tiktoks (fxTikTok's mastodon-style api) ----------
// yahoo only has views, and lots of 100K-view clips are reuploads nobody liked: the 2026-12-01 test pool went
// from 0.1% to 38% likes per view. tnktok also says when a clip is gone or age-restricted (it can't download those).
const STATS_TOP = 24; // find() shows the top 12 after rescoring, so check twice that many
const STATS_PARALLEL = 6;
const STATS_BUDGET_MS = 5000;
let statsDownUntil = 0;

async function tnktokStats(id, ms) {
  const r = await fetch(`https://tnktok.com/api/v1/statuses/${id}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(ms) });
  if (r.status !== 200) throw new Error(`http ${r.status}`);
  const j = await r.json();
  if (j.error) return { gone: j.error }; // "Could not find video data", "Age-restricted video"
  const c = String(j.content || ''); // "<b>❤️ 11.5K 💬 52 🔁 5.1K</b>"
  const n = (icon) => viewCount(c.match(new RegExp(`${icon}\\s*([\\d.,]+[KMB]?)`))?.[1]);
  return { likes: n('❤️'), comments: n('💬'), shares: n('🔁'), duration: j.media_attachments?.[0]?.meta?.original?.duration ?? null };
}

async function addStats(items) {
  if (Date.now() < statsDownUntil) { log('tnktok stats: skipped (down recently)'); return; }
  const todo = items.filter((c) => c.platform === 'tiktok' && c.likes == null).sort((a, b) => b.score - a.score).slice(0, STATS_TOP);
  if (!todo.length) return;
  const t0 = Date.now();
  const until = t0 + STATS_BUDGET_MS;
  const tally = { got: 0, gone: 0, failed: 0 };
  const queue = todo.slice();
  await Promise.all(Array.from({ length: STATS_PARALLEL }, async () => {
    for (let c; Date.now() < until - 500 && (c = queue.shift());) {
      try {
        const s = await tnktokStats(c.id, until - Date.now());
        if (s.gone) { c.gone = s.gone; tally.gone++; continue; }
        Object.assign(c, { likes: s.likes, comments: s.comments, shares: s.shares });
        if (c.duration == null) c.duration = s.duration;
        tally.got++;
      } catch { tally.failed++; }
    }
  }));
  if (!tally.got && tally.failed >= 3) statsDownUntil = Date.now() + 10 * 60e3;
  log(`tnktok stats: ${tally.got}/${todo.length} in ${((Date.now() - t0) / 1000).toFixed(1)}s`
    + `${tally.gone ? `, ${tally.gone} gone or age-restricted` : ''}${tally.failed ? `, ${tally.failed} failed` : ''}`
    + `${queue.length ? `, ${queue.length} out of time` : ''}${Date.now() < statsDownUntil ? ', skipping tnktok stats for 10 min' : ''}`);
}

// ---------- relevance: how much of the prompt a post's title + caption has ----------
const STOP = new Set('a an and are as at be by for from i in is it me my of on or the this to vs with you your'.split(' '));
// @handles keep their dots in one piece, or "@_flora.np" would count as the word "np"
const tokens = (s) => (canon(s).match(/@[\p{L}\p{N}_.]+|#?[\p{L}\p{N}_]+/gu) || [])
  .map((t) => ({ tag: /^[#@]/.test(t), w: t.replace(/[#@_.]/g, '') })).filter((t) => t.w);
const terms = (q) => [...new Set(tokens(q).map((t) => t.w).filter((w) => !STOP.has(w)))];

// share of the prompt's words found. a word counts at the start of a word ("edit" -> "edits", not "credit"),
// anywhere in a hashtag or @handle ("alien" -> #wittyalien), and only whole when under 3 letters
// ("np" -> "P vs NP"). the whole prompt glued together ("#deepwokenedit") counts as every word.
function relevance(text, q) {
  const ts = terms(q);
  if (!ts.length) return 1;
  const toks = tokens(text);
  const glued = ts.join('');
  if (glued.length >= 6 && toks.some((t) => t.w.includes(glued))) return 1;
  const has = (w) => toks.some((t) => (w.length < 3 ? t.w === w : t.w.startsWith(w) || (t.tag && t.w.includes(w))));
  return ts.filter(has).length / ts.length;
}

// ---------- scoring and the random pick ----------
// views (log scale: 1K 0.25, 10K 0.5, 100K 0.75, 1M+ 1) x how much people liked it x how much of the prompt matches.
// new clips only get a small edge, so a viral one from last month beats a 50-view one from today.
const PLATFORM = { tiktok: 1, x: 0.9, youtube: 0.6 };
// (likes + 3x shares) per view, against the test pool's median of 0.18: p10 0.04 -> 0.5x, p90 0.41 -> 1.5x.
// 2000 made-up median views pull small clips toward 1x, so 40 likes from 100 friends isn't a banger.
const LIKED_MEDIAN = 0.18;
const LIKED_PRIOR = 2000;
function liked(c) {
  if (c.likes == null || !c.views) return 1;
  const q = (c.likes + 3 * (c.shares || 0) + LIKED_MEDIAN * LIKED_PRIOR) / (c.views + LIKED_PRIOR);
  return Math.min(1.6, Math.max(0.2, Math.sqrt(q / LIKED_MEDIAN)));
}
function score(c) {
  const views = c.views ?? (c.likes != null ? c.likes / LIKED_MEDIAN : null); // you.com hits have no views
  const pop = views == null ? 0.3 : Math.min(1, Math.max(0.05, (Math.log10(views + 1) - 2) / 4));
  const a = c.ageDays;
  const fresh = a == null ? 0.8 : a <= 7 ? 1 : a <= 30 ? 0.85 : a <= 365 ? 0.7 : 0.55;
  const len = c.duration == null ? 0.9 : c.duration <= 60 ? 1 : 0.75;
  // tiktok's own search knows relevance better than word matching: 2x for its #1, down to 1.5x for #12
  const searched = c.searched ? 2 - Math.min(c.rank ?? 11, 11) / 22 : 1;
  return PLATFORM[c.platform] * c.rel * pop * liked(c) * fresh * len * searched;
}

const tooLong = (c) => c.duration > MAX_SECONDS;
// rel 0 = off-topic: yahoo's search drops words it doesn't know, so gibberish still brings back 20 random tiktoks
const usable = (c) => !tooLong(c) && c.rel > 0;

async function gather(q) {
  const t0 = Date.now();
  checkXSearch(q);
  const named = { tiktok: tiktokSearch.search(q), yahoo: yahoo(q), tikwm: tikwmChain(q) };
  const settled = await Promise.allSettled(Object.values(named));
  const pool = new Map();
  const add = (list) => list.forEach((c) => {
    const k = `${c.platform}:${c.id}`;
    const old = pool.get(k);
    if (old && !c.play) return;
    const rel = relevance(`${c.title} ${c.desc || ''}`, q);
    // hashtag-chain posts match by construction; tiktok's own search counts as at least half a match
    c.rel = c.tagged ? 1 : c.searched ? Math.max(0.5, rel) : rel;
    pool.set(k, old ? { ...old, ...c } : c); // tikwm's mp4 keeps tiktok search's likes
  });
  let failures = 0;
  Object.keys(named).forEach((name, i) => {
    if (settled[i].status === 'fulfilled') add(settled[i].value);
    else { failures++; log(`${name} failed:`, settled[i].reason?.message || settled[i].reason); }
  });
  const count = (fn) => [...pool.values()].filter((c) => usable(c) && fn(c)).length;
  if (count((c) => c.platform === 'tiktok' && c.rel === 1) < 3) {
    try { add(await youSearch(q)); } catch (e) { failures++; log('you.com failed:', e.message); }
  }
  if (count(() => true) < 3) {
    try { add(await youtubeSearch(q)); } catch (e) { failures++; log('yt-dlp search failed:', e.message); }
  }
  const all = [...pool.values()];
  const fine = all.filter(usable);
  // keep only posts with every word when there are enough of them, else at least half the words
  const enough = (bar) => fine.filter((c) => c.rel >= bar).length >= 3;
  const bar = enough(1) ? 1 : enough(0.5) ? 0.5 : 0.01;
  const matched = fine.filter((c) => c.rel >= bar);
  matched.forEach((c) => { c.score = score(c); });
  await addStats(matched); // picks which tiktoks to check by this first score
  const ok = matched.filter((c) => !c.gone && !tooLong(c)); // tnktok fills in durations you.com didn't have
  ok.forEach((c) => { c.score = score(c); });
  const n = (fn) => all.filter(fn).length;
  log(`"${q}": ${ok.length} usable of ${all.length} (${n(tooLong)} too long, ${n((c) => c.rel === 0)} off-topic, ${fine.length - matched.length} partial match, ${n((c) => c.gone)} gone) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return { items: ok, allFailed: failures >= 3 && !all.length };
}

// cache per query: 3h, ~200 queries. signed mp4 urls inside may expire; /video falls back to a resolve.
const CACHE_MS = 3 * 3600e3;
const cache = new Map();

// -> { items: up to `tries` candidates in the order to try, poolSize, socialFound, allFailed }
async function find(q, { seen = new Set(), tries = 3 } = {}) {
  const key = squash(q);
  let hit = cache.get(key);
  if (hit && Date.now() - hit.at > CACHE_MS) { cache.delete(key); hit = null; }
  const unseen = (items) => items.filter((c) => !seen.has(`${c.platform}:${c.id}`));
  if (!hit || !unseen(hit.items).length) {
    const g = await gather(q);
    if (g.allFailed) return { items: [], poolSize: 0, allFailed: true };
    hit = { at: Date.now(), items: g.items };
    cache.delete(key);
    cache.set(key, hit);
    if (cache.size > 200) cache.delete(cache.keys().next().value);
  }
  // everything here was already posted in this channel: allow repeats rather than nothing
  let ranked = unseen(hit.items);
  if (!ranked.length) ranked = hit.items.slice();
  // youtube is only the fallback: leave it out while there are enough tiktoks / x posts
  const social = ranked.filter((c) => c.platform !== 'youtube');
  if (social.length >= 3) ranked = social;
  ranked = ranked.sort((a, b) => b.score - a.score).slice(0, 12);
  ranked = ranked.filter((c) => c.score >= ranked[0].score * 0.3); // the tail is 400-view leftovers
  // weighted random without replacement: better scores come up more often, not always
  const picks = [];
  while (ranked.length && picks.length < tries) {
    let r = Math.random() * ranked.reduce((s, c) => s + c.score, 0);
    const i = Math.max(0, ranked.findIndex((c) => (r -= c.score) <= 0));
    picks.push(ranked.splice(i, 1)[0]);
  }
  return { items: picks, poolSize: hit.items.length, socialFound: hit.items.some((c) => c.platform !== 'youtube') };
}

module.exports = { find, memeQuery, canon, tikwmDown };
