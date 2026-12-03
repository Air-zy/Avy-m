// /video [prompt]: a random short video about the prompt (empty = the meme in Avy's status).
// Search lives in modules/videoSearch.js; this file posts it: attach the mp4 when it fits,
// otherwise a fixer link (tnktok / fixupx) that discord plays inline. Raw cdn links expire, never post those.
const { AttachmentBuilder, MessageFlags } = require('discord.js');
const search = require('../modules/videoSearch.js');
const { resolve, UserError } = require('../modules/downloadAny.js');
const { currentMeme } = require('../modules/memeStatus.js');
const { fetchMedia } = require('./tomp4.js');

const CAP = 15 * 1024 * 1024; // discord.js holds 2-3x the file in memory while uploading, on a 512MB box
// The biggest file to attach where discord's upload limit is `limit`. Without one it's 10MB,
// the limit in servers without boosts and in DMs.
const uploadCap = (limit) => Math.min(limit || 10 << 20, CAP);
const COOLDOWN_MS = 15000;
const log = (...a) => console.log('[video]', ...a);

// ---------- limits: per-user cooldown, one search at a time, recent posts per channel ----------
const lastUse = new Map();
let chain = Promise.resolve();
let waiting = 0;
function queued(fn) {
  if (waiting >= 3) return null;
  waiting++;
  const p = chain.then(fn).finally(() => { waiting--; });
  chain = p.catch(() => {});
  return p;
}

const recent = new Map(); // channelId -> [{ key, at }], so the same clip doesn't come back for a day
function seenIn(channelId) {
  const list = (recent.get(channelId) || []).filter((r) => Date.now() - r.at < 864e5).slice(-50);
  recent.set(channelId, list);
  return new Set(list.map((r) => r.key));
}
function remember(channelId, c) {
  const list = recent.get(channelId) || [];
  list.push({ key: `${c.platform}:${c.id}`, at: Date.now() });
  recent.set(channelId, list.slice(-50));
  if (recent.size > 2000) recent.delete(recent.keys().next().value);
}

// ---------- posting one candidate ----------
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timed out')), ms))]);

function ago(days) {
  if (days == null) return null;
  const h = days * 24;
  return h < 1 ? `${Math.max(1, Math.round(h * 60))}m ago` : h < 48 ? `${Math.round(h)}h ago` : `${Math.round(days)}d ago`;
}

function footer(c, { link = false } = {}) {
  const who = c.author && (c.platform === 'youtube' ? c.author : `@${c.author}`);
  const bits = [c.platform, who, ago(c.ageDays)].filter(Boolean).join(' · ');
  // <> keeps discord from making a second embed for the source link
  return link ? `-# [${bits}](<${c.url}>)` : `-# ${bits}`;
}
// A video post, told apart by the footer line above. Avy's chat leaves these out of its history.
const isVideoPost = (content) => /^-# \[?(tiktok|youtube|x)( · |\]|$)/m.test(content);

const fixer = (c) => (c.platform === 'tiktok' ? `https://tnktok.com/@${c.author}/video/${c.id}` : `https://fixupx.com/i/status/${c.id}`);
const asFile = (c, buf, from) => ({ content: footer(c, { link: true }), files: [new AttachmentBuilder(buf, { name: `${c.platform}_${c.id}.mp4` })], how: `attached ${(buf.length / 1048576).toFixed(1)}MB from ${from}` });
const asLink = (c, why) => ({ content: `${fixer(c)}\n${footer(c)}`, how: `fixer link (${why})` });

const DISCORDBOT = 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)';

// tikwm is blocked from Koyeb (403, 2026-11-28), so tiktoks come through the fixers' own downloads:
// tnktok's /generate/video/<id>.mp4 redirects to a freshly signed tiktok cdn mp4 and 404s for deleted
// posts; kktiktok sends Discordbot straight to the mp4. tikwm (via resolve) is only the last try:
// downloadAny skips it for 30 min after a 403, and then this posts a fixer link.
async function prepareTiktok(c, cap) {
  let [buf, failed] = await fetchMedia(`https://tnktok.com/generate/video/${c.id}.mp4`, cap);
  if (buf) return asFile(c, buf, 'tnktok');
  if (typeof failed === 'number') return asLink(c, 'too big to attach');
  if (/^404/.test(failed)) { log(`tiktok ${c.id} is gone (tnktok 404), skipped`); return null; }
  log(`tnktok download for ${c.id} failed (${String(failed).slice(0, 100)})`);

  [buf, failed] = await fetchMedia(`https://www.kktiktok.com/@${c.author}/video/${c.id}`, cap, { 'User-Agent': DISCORDBOT });
  if (buf) return asFile(c, buf, 'kktiktok');
  if (typeof failed === 'number') return asLink(c, 'too big to attach');
  log(`kktiktok download for ${c.id} failed (${String(failed).slice(0, 100)})`);

  return viaResolve(c, cap);
}

// -> { content, files?, how } to post, or null when this candidate is dead / unsafe / not a video
async function prepare(c, cap) {
  if (c.platform === 'youtube') return { content: `${c.url}\n${footer(c)}`, how: 'youtube link' }; // discord plays these itself
  if (c.platform === 'tiktok') return prepareTiktok(c, cap);
  return viaResolve(c, cap);
}

// tikwm (tiktok) / fxtwitter (x) through downloadAny, the same resolvers /tomp4 uses
async function viaResolve(c, cap) {
  let found;
  try {
    found = await withTimeout(resolve(c.url, { limit: cap, noYtdlp: true }), 15000);
  } catch (e) {
    // tikwm/fxtwitter answered that the post is gone: skip it. no answer at all: tiktok can still go out as a
    // fixer link (discord fetches that, not us); x can't, because without fxtwitter we can't see its nsfw flag.
    const unreachable = !(e instanceof UserError) || /no answer|not answering/.test(e.message);
    log(`resolve ${c.platform} ${c.id}: ${e.message}`);
    return unreachable && c.platform === 'tiktok' ? asLink(c, 'tikwm unreachable') : null;
  }
  if (found.items.some((i) => i.sensitive)) { log(`x ${c.id} is marked sensitive, skipped`); return null; }
  const v = found.items.find((i) => i.kind === 'video');
  if (!v) { log(`${c.platform} ${c.id} has no video (slideshow / photos), skipped`); return null; }
  let [buf, failed] = await fetchMedia(v.url, cap);
  if (!buf && v.alt) [buf, failed] = await fetchMedia(v.alt, cap);
  if (buf) return asFile(c, buf, found.source);
  return asLink(c, typeof failed === 'number' ? 'too big to attach' : `download failed: ${String(failed).slice(0, 80)}`);
}

// ---------- the command ----------
module.exports = async (interaction) => {
  const typed = interaction.options.getString('prompt');
  const ephemeral = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });

  let q;
  let fromStatus = false;
  if (typed && typed.trim()) {
    if (/https?:\/\/|<[@#&!]|@everyone|@here/i.test(typed)) return ephemeral('just words pls, no links or pings');
    q = search.canon(typed).slice(0, 100);
  } else {
    const meme = currentMeme();
    if (!meme) return ephemeral('no meme in my status rn, give me something to search');
    q = search.memeQuery(meme);
    fromStatus = true;
  }

  const wait = cooldown(interaction.user.id);
  if (wait) return ephemeral(`slow down, try again in ${wait}s`);

  await interaction.deferReply();
  const job = queued(() => run(interaction, q, fromStatus));
  if (!job) {
    await interaction.editReply("busy finding someone else's video, try again in a minute");
    return;
  }
  await job.catch(async (e) => {
    log('crashed:', e);
    await interaction.editReply('something broke sorry!\n' + String(e.message || e).slice(0, 300)).catch(() => {});
  });
};

async function run(interaction, q, fromStatus) {
  const cap = uploadCap(interaction.attachmentSizeLimit);
  const channelId = interaction.channelId || interaction.user.id;
  const got = await pick(q, { channelId, cap, who: `user ${interaction.user.id}` });
  if (got.error) { await interaction.editReply(got.error); return; }

  const { post, c, found } = got;
  const notes = [];
  if (fromStatus) notes.push(`-# "${q}" (the meme in my status)`);
  if (c.platform === 'youtube' && !found.socialFound) notes.push("-# no tiktoks for that, here's a youtube one instead");
  await interaction.editReply({
    content: [post.content, ...notes].join('\n').slice(0, 2000),
    files: post.files || [],
    allowedMentions: { parse: [] },
  });
}

// ---------- shared with avy's chat (chat_bot/tools/send_video.js) ----------

// Seconds until this user can get another video; 0 means now, and starts their cooldown.
function cooldown(userId) {
  const wait = (lastUse.get(userId) || 0) + COOLDOWN_MS - Date.now();
  if (wait > 0) return Math.ceil(wait / 1000);
  lastUse.set(userId, Date.now());
  return 0;
}

// Finds a video for q and gets it ready to post: { post, c, found } (post is { content, files? }),
// or { error } with a message for the user. Run it through queued(), one search at a time.
async function pick(q, { channelId, cap, who }) {
  const t0 = Date.now();
  const found = await search.find(q, { seen: seenIn(channelId) });
  if (found.allFailed) return { error: 'my video sources are all down rn, try later' };
  if (!found.items.length) return { error: `couldn't find a video for "${q}", try the meme's name or fewer words` };

  for (const c of found.items) {
    if (Date.now() - t0 > 60000) break;
    let post;
    try { post = await prepare(c, cap); } catch (e) { log(`prepare ${c.platform} ${c.id} crashed:`, e.message); }
    if (!post) continue;
    remember(channelId, c);
    log(`"${q}" -> ${c.platform} ${c.id} via ${c.via}, ${post.how}, score ${c.score?.toFixed(2)}, ${((Date.now() - t0) / 1000).toFixed(1)}s, ${who}`);
    return { post, c, found };
  }
  return { error: `found stuff for "${q}" but none of it would load, try again in a bit` };
}

Object.assign(module.exports, { cooldown, pick, queued, uploadCap, isVideoPost });
