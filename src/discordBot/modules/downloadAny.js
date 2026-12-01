// Turns a pasted link into every photo/video in that post.
// resolve(text, { limit }) -> { source, items: [{ kind, url, ext, alt?, headers? }] }
//   kind: 'video' | 'image' | 'audio'; alt: smaller fallback url; limit: bytes discord will take.
// Each site uses whatever free source actually worked when tested (2026-11-27), and anything
// unknown or failing goes to yt-dlp. UserError messages are safe to show in discord.
const ytdlp = require('./ytdlp.js');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
const T = (ms = 20000) => AbortSignal.timeout(ms);

class UserError extends Error {
  // final: the answer is definitive (e.g. post has no media), so don't bother asking yt-dlp
  constructor(message, { final = false } = {}) { super(message); this.final = final; }
}

function normalize(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"]+/i);
  if (!m) throw new UserError("that doesn't look like a link", { final: true });
  const u = new URL(m[0].replace(/^http:/i, 'https:'));
  u.hostname = u.hostname.toLowerCase().replace(/^(www|m|mobile|web)\./, '');
  return u;
}

async function redirectOf(url, ua = UA) {
  const r = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': ua }, signal: T() });
  const loc = r.headers.get('location');
  return loc ? new URL(loc, url).href : null;
}

// t.co, vm.tiktok.com, fb.watch, pin.it... follow a few hops to the real post
const SHORT_HOSTS = /^(t\.co|vm\.tiktok\.com|vt\.tiktok\.com|fb\.watch|pin\.it|api\.pinterest\.com|redd\.it)$/;
const isShort = (u) => SHORT_HOSTS.test(u.hostname) || (u.hostname === 'tiktok.com' && u.pathname.startsWith('/t/'));
async function unshorten(u) {
  for (let hop = 0; hop < 4 && isShort(u); hop++) {
    // plain UA: t.co hands browsers a js page instead of a redirect
    const loc = await redirectOf(u.href, 'avy-tomp4').catch(() => null);
    if (!loc) throw new UserError("couldn't open that short link", { final: true });
    u = normalize(loc);
  }
  return u;
}

// ---------- X / Twitter: api.fxtwitter.com, no key, every media type ----------
const X_HOSTS = /^(x|twitter|fxtwitter|vxtwitter|fixupx|fixvx|twittpr)\.com$/;
async function x(u, limit) {
  const id = u.pathname.match(/\/status(?:es)?\/(\d+)/)?.[1];
  if (!id) throw new UserError('need a link to a specific post', { final: true });
  const r = await fetch(`https://api.fxtwitter.com/status/${id}`, { headers: { 'User-Agent': 'avy-tomp4' }, signal: T() });
  const j = await r.json().catch(() => null);
  if (j?.code === 404) throw new UserError('post not found (deleted?)', { final: true });
  if (j?.code === 401) throw new UserError("that account is private or suspended", { final: true });
  if (!j || j.code !== 200) throw new UserError(`x is not answering (${j?.code || r.status})`);
  // a quote post with no media of its own: use the quoted post's media
  const media = j.tweet.media?.all?.length ? j.tweet.media.all : (j.tweet.quote?.media?.all || []);
  if (!media.length) throw new UserError('that post has no photos or videos', { final: true });
  const sensitive = !!(j.tweet.possibly_sensitive || j.tweet.quote?.possibly_sensitive); // /video skips these
  return media.map((m) => ({ ...xItem(m, limit), sensitive }));
}

function xItem(m, limit) {
  if (m.type === 'photo') {
    return { kind: 'image', url: m.url + (m.url.includes('?') ? '' : '?name=orig'), ext: m.url.match(/\.(jpe?g|png|webp)\b/)?.[1] || 'jpg' };
  }
  // videos and gifs: best bitrate whose estimated size still fits, worst one as fallback
  const mp4s = (m.variants || []).filter((v) => v.content_type === 'video/mp4').sort((a, b) => b.bitrate - a.bitrate);
  const fits = mp4s.find((v) => !m.duration || (v.bitrate * m.duration) / 8 < limit * 0.9);
  const worst = mp4s[mp4s.length - 1];
  const best = fits || worst;
  return { kind: 'video', url: best?.url || m.url, alt: worst && worst !== best ? worst.url : null, ext: 'mp4' };
}

// ---------- Instagram: RapidAPI (200 requests/month on this key) ----------
async function instagram(u) {
  if (u.pathname.startsWith('/share/')) {
    // share links only redirect for link-preview crawlers, browsers get a js page
    const loc = await redirectOf(u.href, 'facebookexternalhit/1.1').catch(() => null);
    if (!loc) throw new UserError("couldn't open that share link, try the post's own link");
    u = normalize(loc);
  }
  if (u.pathname.startsWith('/stories/')) throw new UserError("stories need a logged-in account, can't do those", { final: true });
  const code = u.pathname.match(/\/(?:p|reels?|tv)\/([A-Za-z0-9_-]+)/)?.[1];
  if (!code) throw new UserError('need a link to a post or reel', { final: true });
  const key = process.env.rapidApiKey;
  if (!key) throw new Error('rapidApiKey missing');

  let j = {};
  // the api sometimes says not_found for real posts; the same call works seconds later
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 2000));
    const r = await fetch(`https://social-media-video-downloader.p.rapidapi.com/instagram/v3/media/post/details?shortcode=${encodeURIComponent(code)}&renderableFormats=720p,highres`, {
      headers: { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': 'social-media-video-downloader.p.rapidapi.com' },
      signal: T(30000),
    });
    const left = r.headers.get('x-ratelimit-requests-remaining');
    if (left !== null && Number(left) < 20) console.log('[tomp4] instagram quota left this month:', left);
    if (r.status === 429) throw new UserError('instagram quota is used up for this month');
    j = await r.json().catch(() => ({}));
    if (j.error?.code !== 'not_found') break;
  }
  if (j.error) throw new UserError('instagram: ' + (j.error.code === 'not_found' ? "can't find that post (private, deleted or age-restricted?)" : j.error.message));
  const items = (j.contents || []).map((c) => c.videos?.[0] ? { kind: 'video', url: c.videos[0].url, ext: 'mp4' }
    : c.images?.[0] ? { kind: 'image', url: c.images[0].url, ext: 'jpg' } : null).filter(Boolean);
  if (!items.length) throw new UserError('nothing downloadable in that post');
  return items;
}

// ---------- TikTok: tikwm, videos and photo slideshows (free tier: ~1 request/second) ----------
// calls wait for their own slot 1.1s apart. Koyeb's IP gets 403s (2026-11-28), so after one, skip tikwm for 30 min
let tikwmNext = 0;
let tikwmDownUntil = 0;
async function tikwmSlot() {
  const at = Math.max(Date.now(), tikwmNext);
  tikwmNext = at + 1100;
  if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()));
}

async function tiktok(u) {
  if (!/\/(video|photo)\/\d+/.test(u.pathname)) throw new UserError('that tiktok link is dead or not a post', { final: true });
  if (Date.now() < tikwmDownUntil) throw new UserError('tiktok: tikwm not answering (blocked recently)');
  await tikwmSlot();
  const r = await fetch('https://www.tikwm.com/api/?hd=1&url=' + encodeURIComponent(u.href), { headers: { 'User-Agent': UA }, signal: T(25000) });
  if (r.status === 403 || r.status === 429) {
    tikwmDownUntil = Date.now() + 30 * 60e3;
    throw new UserError(`tiktok: tikwm not answering (${r.status}), skipping it for 30 min`);
  }
  const j = await r.json().catch(() => null);
  if (!j || j.code !== 0) throw new UserError('tiktok: ' + (j?.msg || 'no answer'));
  const d = j.data;
  if (d.images?.length) {
    const items = d.images.map((url) => ({ kind: 'image', url, ext: 'jpg' }));
    if (d.music) items.push({ kind: 'audio', url: d.music, ext: 'mp3' });
    return items;
  }
  const best = d.hdplay || d.play;
  return [{ kind: 'video', url: best, alt: d.play && d.play !== best ? d.play : null, ext: 'mp4' }];
}

// ---------- Facebook: the page itself has browser_native_{hd,sd}_url ----------
async function facebook(u) {
  const html = await (await fetch(u.href, {
    headers: { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.5', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'none' },
    signal: T(),
  })).text();
  const pick = (k) => { const m = html.match(new RegExp(`"${k}":(".*?")`)); return m ? JSON.parse(m[1]) : null; };
  const hd = pick('browser_native_hd_url');
  const sd = pick('browser_native_sd_url');
  if (!hd && !sd) {
    throw new UserError(u.pathname.startsWith('/share/')
      ? "facebook share links don't work, open it and copy the video's own link"
      : 'no public video there (private, or a photo post?)');
  }
  return [{ kind: 'video', url: hd || sd, alt: hd && sd ? sd : null, ext: 'mp4' }];
}

// ---------- Bluesky: public api, video via getBlob = the original mp4 (no hls) ----------
async function bluesky(u) {
  const m = u.pathname.match(/\/profile\/([^/]+)\/post\/([a-z0-9]+)/);
  if (!m) throw new UserError('need a link to a bluesky post', { final: true });
  const j = await (await fetch(`https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?depth=0&uri=at://${m[1]}/app.bsky.feed.post/${m[2]}`, { signal: T() })).json();
  if (!j.thread?.post) throw new UserError('bluesky post not found', { final: true });
  let e = j.thread.post.embed;
  if (e?.media) e = e.media; // quote post with media
  if (e?.$type === 'app.bsky.embed.images#view') return e.images.map((i) => ({ kind: 'image', url: i.fullsize, ext: 'jpg' }));
  if (e?.$type === 'app.bsky.embed.video#view') {
    const did = j.thread.post.author.did;
    const doc = did.startsWith('did:web:')
      ? await (await fetch(`https://${did.slice(8)}/.well-known/did.json`, { signal: T() })).json()
      : await (await fetch(`https://plc.directory/${did}`, { signal: T() })).json();
    const pds = doc.service.find((s) => s.type === 'AtprotoPersonalDataServer').serviceEndpoint;
    return [{ kind: 'video', url: `${pds}/xrpc/com.atproto.sync.getBlob?did=${did}&cid=${e.cid}`, ext: 'mp4' }];
  }
  throw new UserError('that post has no photos or videos', { final: true });
}

// ---------- everything else ----------
const YTDLP_ERRORS = [
  [/Unsupported URL/i, (u) => `${u.hostname} isn't supported`],
  [/Sign in to confirm/i, () => "youtube is blocking the bot's server right now"],
  [/authentication is required|logged-in|login required|--cookies/i, (u) => `${u.hostname} needs a logged-in account for that, can't do it`],
  [/private|unavailable|removed|does not exist|404/i, () => 'that video is private or gone'],
];
async function viaYtdlp(u, limit) {
  const mb = Math.max(1, Math.floor(limit / 1048576));
  // b = one file with audio+video (no ffmpeg on the box); prefer an mp4 that fits
  const fmt = `b[ext=mp4][filesize<?${mb}M][filesize_approx<?${mb}M]/b[ext=mp4]/b`;
  const youtube = /(^|\.)(youtube\.com|youtu\.be)$/.test(u.hostname);
  let out;
  try {
    out = await ytdlp.run(['-J', '-f', fmt, '--no-playlist', '--playlist-items', '1:10', u.href], { needMB: youtube ? 300 : 120 });
  } catch (e) {
    if (e.message === 'busy') throw new UserError('too many downloads at once, try again in a minute');
    if (e.message === 'lowmem') throw new UserError(`the server is low on memory right now${youtube ? ' (youtube needs a lot)' : ''}, try again in a bit`);
    const known = YTDLP_ERRORS.find(([re]) => re.test(e.message));
    throw new UserError(known ? known[1](u) : `${u.hostname}: ${e.message.slice(0, 200)}`);
  }
  const j = JSON.parse(out);
  const list = (j._type === 'playlist' ? j.entries : [j]).filter((e) => e?.url);
  if (!list.length) throw new UserError('nothing downloadable there');
  return list.map((e) => ({
    kind: e.vcodec === 'none' ? 'audio' : 'video',
    url: e.url,
    ext: e.ext || 'mp4',
    headers: e.http_headers,
  }));
}

// ---------- Pinterest: yt-dlp does video pins, photo pins come from the page's og:image ----------
async function pinterest(u, limit) {
  try {
    return await viaYtdlp(u, limit);
  } catch (e) {
    const html = await (await fetch(u.href, { headers: { 'User-Agent': 'facebookexternalhit/1.1' }, signal: T() })).text().catch(() => '');
    const src = html.match(/<meta[^>]*property="og:image"[^>]*>/)?.[0].match(/content="([^"]+)"/)?.[1];
    if (!src) throw new UserError(e.message, { final: true });
    const full = src.replace(/\/\d+x\//, '/originals/');
    return [{ kind: 'image', url: full, alt: full !== src ? src : null, ext: src.match(/\.(jpe?g|png|gif|webp)$/i)?.[1] || 'jpg' }];
  }
}

const DIRECT = /\.(mp4|mov|webm|m4v|jpe?g|png|gif|webp|mp3|m4a|ogg)$/i;
const IMAGE_EXT = /\.(jpe?g|png|gif|webp)$/i;

// noYtdlp: for /video, which would rather try its next search result than start a 120-300MB yt-dlp
async function resolve(text, { limit = 10 << 20, noYtdlp = false } = {}) {
  const u = await unshorten(normalize(text));
  const h = u.hostname;
  let source = 'yt-dlp';
  let handler = null;
  if (DIRECT.test(u.pathname)) {
    const ext = u.pathname.split('.').pop().toLowerCase();
    return { source: 'direct', items: [{ kind: IMAGE_EXT.test(u.pathname) ? 'image' : 'video', url: u.href, ext }] };
  }
  if (X_HOSTS.test(h)) [source, handler] = ['fxtwitter', x];
  else if (/(^|\.)instagram\.com$/.test(h)) [source, handler] = ['instagram', instagram];
  else if (/(^|\.)tiktok\.com$/.test(h)) [source, handler] = ['tikwm', tiktok];
  else if (/(^|\.)facebook\.com$/.test(h)) [source, handler] = ['facebook', facebook];
  else if (h === 'bsky.app') [source, handler] = ['bluesky', bluesky];
  else if (/(^|\.)pinterest\./.test(h)) [source, handler] = ['pinterest', pinterest];

  let items;
  if (handler) {
    try {
      items = await handler(u, limit);
    } catch (e) {
      if (e.final || noYtdlp) throw e;
      // the free source is down or confused: yt-dlp knows most of these sites too
      console.log(`[tomp4] ${source} failed (${e.message}), trying yt-dlp`);
      try { items = await viaYtdlp(u, limit); source = 'yt-dlp'; } catch { throw e instanceof UserError ? e : new UserError(`${source} broke: ${String(e.message).slice(0, 200)}`); }
    }
  } else {
    items = await viaYtdlp(u, limit);
  }
  return { source, items: items.slice(0, 10) }; // discord: 10 attachments per message
}

module.exports = { resolve, UserError, normalize, UA };
