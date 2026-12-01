// TikTok's own search, no browser. Found 2026-12-01 (reports/TikTok search github survey.md, gitignored):
// the signer from sangzun-han/Tiktok-Api (tiktokSign.js) plus the exact params a real Chrome sends to
// /api/search/item/full/ plus a logged-in session cookie works over plain fetch, 12 results per call, ~1.2s.
// Logged-out search gets cut off after ~12 calls, and TLS isn't checked, so plain fetch is fine.
// The session cookie is env `ttwid` (a full cookie string, encrypted with avyPublicClusterKey).
// device_id / odinId come from the logged-in /explore page at runtime, so nothing account-linked lives in the repo.
const envDecrypt = require('../../envDecrypt.js');
const { signRequest } = require('./tiktokSign.js');

const ORIGIN = 'https://www.tiktok.com';
// must match browser_version below: X-Dynosaur and X-Gnarly both hash it
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/158.0.0.0 Safari/537.36';
// copied from Chrome's own search request (2026-12-01), sorted like the web app sends them
const AB_VERSIONS = '77713254,70508271,73720540,76403724,77400792,77410700,77494092,77514875,77544854,77596707,77626767,77629763,77633033,77643189,77648628,77649867,77650215,77658680,77674413,77683058,77700717,77706382,77706754,77706814,77722247,77761443,77773718,77778838,77788668,70405643,71057832,71200802,73171280,73208420,74276218,74844724,75330961,77784175';
const SEARCH_CODE = '{"tiktok":{"client_params_x":{"search_engine":{"ies_mt_user_live_video_card_use_libra":1,"mt_search_general_user_live_card":1}},"search_server":{}}}';
const MAX_SECONDS = 180;
const log = (...a) => console.log('[video]', ...a);

// ---------- session: cookie jar (msToken rotates on every reply) + device ids from the page ----------
let jar = null;
let ids = null; // { deviceId, odinId, webIdTime, region, at }
let downUntil = 0;
let empties = 0;

function loadJar() {
  if (jar) return jar;
  const raw = envDecrypt(process.env.avyPublicClusterKey, process.env.ttwid || '');
  jar = {};
  for (const p of String(raw).replace(/^"|"$/g, '').split(';')) {
    const i = p.indexOf('=');
    if (i > 0) jar[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  if (!jar.sessionid && !jar.sid_tt) log('tiktok search: env ttwid has no sessionid, logged-out search gets cut off fast');
  return jar;
}
const cookieHeader = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
function keepCookies(res) {
  for (const c of res.headers.getSetCookie?.() || []) {
    const first = c.split(';', 1)[0];
    const i = first.indexOf('=');
    if (i > 0 && first.slice(i + 1)) jar[first.slice(0, i).trim()] = first.slice(i + 1).trim();
  }
}

async function identity() {
  if (ids && Date.now() - ids.at < 6 * 3600e3) return ids;
  loadJar();
  const r = await fetch(`${ORIGIN}/explore`, {
    headers: { 'User-Agent': UA, Cookie: cookieHeader(), Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(15000),
  });
  keepCookies(r);
  const html = await r.text();
  const m = html.match(/<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/);
  const ctx = m && JSON.parse(m[1]).__DEFAULT_SCOPE__?.['webapp.app-context'];
  if (!ctx?.wid) throw new Error(`no device id on /explore (http ${r.status}, ${html.length}B)`);
  ids = { deviceId: ctx.wid, odinId: ctx.odinId || '', webIdTime: ctx.webIdCreatedTime || String(Math.floor(Date.now() / 1000)), region: ctx.region || 'US', at: Date.now() };
  log(`tiktok search: session ready (region ${ids.region}, logged in: ${Boolean(ctx.user?.uid || jar.sessionid)})`);
  return ids;
}

function params(keyword, id) {
  return Object.entries({
    WebIdLastTime: id.webIdTime, aid: '1988', app_language: 'en', app_name: 'tiktok_web', browser_language: 'en-US',
    browser_name: 'Mozilla', browser_online: 'true', browser_platform: 'Win32', browser_version: UA.slice(8),
    channel: 'tiktok_web', client_ab_versions: AB_VERSIONS, cookie_enabled: 'true', count: '12', cursor: '0',
    data_collection_enabled: 'false', device_id: id.deviceId, device_platform: 'web_pc', focus_state: 'true',
    from_page: 'search', history_len: '3', is_fullscreen: 'false', is_non_personalized_search: '0', is_page_visible: 'true',
    keyword, odinId: id.odinId, offset: '0', os: 'windows', priority_region: '', referer: '', region: id.region,
    root_referer: '', screen_height: '900', screen_width: '1366', tz_name: 'America/Los_Angeles', user_is_login: 'false',
    web_search_code: SEARCH_CODE, webcast_language: 'en',
  }).map(([k, v]) => [k, strictEncode(v)]);
}
// encode like the web app (browser_version came as "5.0%20%28Windows..."): plain encodeURIComponent leaves
// !'()* alone, and a raw ' in the keyword made tiktok refuse the search ("you're walking down a hallway")
const strictEncode = (v) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

// -> candidates shaped like videoSearch.js's (with likes/shares already in, so tnktok stats skip them)
async function search(q) {
  if (Date.now() < downUntil) { log('tiktok search: skipped (cut off recently)'); return []; }
  if (!process.env.ttwid) { log('tiktok search: no env ttwid, skipped'); return []; }
  const t0 = Date.now();
  const id = await identity();
  const signed = signRequest(params(q, id), { userAgent: UA, msToken: jar.msToken || '' });
  const r = await fetch(`${ORIGIN}/api/search/item/full/?${signed.query}`, {
    headers: {
      'User-Agent': UA, Cookie: cookieHeader(), Accept: 'application/json, text/plain, */*', 'Accept-Language': 'en-US,en;q=0.9',
      Referer: `${ORIGIN}/search/video?q=${encodeURIComponent(q)}`,
    },
    signal: AbortSignal.timeout(15000),
  });
  keepCookies(r);
  const text = await r.text();
  const verify = r.headers.get('bdturing-verify');
  let list = null;
  try { list = JSON.parse(text).item_list; } catch { /* empty body = refused */ }
  if (!text.length || verify) {
    // an empty 200 is how tiktok says no: twice in a row, back off (and drop the ids in case they went stale)
    empties++;
    ids = null;
    if (empties >= 2) downUntil = Date.now() + 30 * 60e3;
    throw new Error(`tiktok search refused (http ${r.status}, ${verify ? 'captcha' : 'empty'}${empties >= 2 ? ', skipping it for 30 min' : ''})`);
  }
  empties = 0;
  const items = (list || []).filter((it) => !it.isAd && !it.imagePost && it.video?.duration > 0 && it.video.duration <= MAX_SECONDS);
  log(`tiktok search: ${list?.length || 0} results, ${items.length} usable, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return items.map((it, rank) => ({
    rank, // tiktok's own order: videoSearch.js boosts the top ones most
    platform: 'tiktok',
    id: it.id,
    author: it.author?.uniqueId,
    url: `https://www.tiktok.com/@${it.author?.uniqueId}/video/${it.id}`,
    title: it.desc || '',
    desc: (it.contents || []).map((c) => c.desc).join(' '), // carousel / long captions
    duration: it.video.duration,
    ageDays: (Date.now() / 1000 - it.createTime) / 86400,
    views: it.stats?.playCount ?? null,
    likes: it.stats?.diggCount ?? null,
    comments: it.stats?.commentCount ?? null,
    shares: it.stats?.shareCount ?? null,
    searched: true, // tiktok's own search picked it, so trust it a bit even without the words in the caption
    via: 'tiktok search',
  }));
}

module.exports = { search };
