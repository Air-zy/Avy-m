const envDecrypt = require('../../envDecrypt.js');
const { chat } = require('./llm.js');
const { buildHistory, render, speakerName, stripOwnLabel, FORMAT_NOTE } = require('./history.js');
const { createLineSender } = require('./sendLines.js');

// avy's persona lives encrypted in the env, followed by the note on how the chat works.
// Built on first use, like llm.js's config, so a host without the var still boots.
let systemPrompt;
const getSystemPrompt = () =>
  systemPrompt ??= envDecrypt(process.env.avyKey, process.env.SYSTEM_PROMPT).trim() + '\n\n' + FORMAT_NOTE;

// Each person gets at most this many messages to avy per minute, wherever they talk to
// avy; past it they're ignored (and logged) until the minute is up.
const USER_LIMIT = 10;
const recentByUser = new Map(); // user id -> times of their messages to avy in the last minute

function underLimit(userId) {
  const now = Date.now();
  const recent = (recentByUser.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= USER_LIMIT) return false;
  recent.push(now);
  recentByUser.set(userId, recent);
  return true;
}

// Running totals for the logs, reset at midnight UTC
const today = { day: '', replies: 0, cost: 0 };
function addToToday(cost) {
  const day = new Date().toISOString().slice(0, 10);
  if (today.day !== day) Object.assign(today, { day, replies: 0, cost: 0 });
  today.replies++;
  today.cost += cost;
}

// Real people only: in DMs, when they @ avy, or when they reply to one of avy's messages
// (ping on or off). @everyone and role pings don't count.
function shouldRespond(client, message) {
  if (message.author.bot || message.system) return false;
  if (!message.inGuild()) return true; // a DM
  if (message.mentions.repliedUser?.id === client.user.id) return true;
  return message.mentions.has(client.user, { ignoreEveryone: true, ignoreRoles: true, ignoreRepliedUser: true });
}

// One reply at a time per channel, so two replies never stream into each other. A message
// that comes in meanwhile isn't dropped: the newest one waits, and when the current reply
// is out avy answers it with fresh history, which has everything said in between. If it had
// already reached avy before that reply was written, the reply covered it and it's dropped.
const waiting = new Map(); // channel id -> newest message waiting for a reply (null: none yet)

async function handleChat(client, message) {
  if (!shouldRespond(client, message)) return;

  const name = speakerName(message.author);
  // Without the MessageContent intent, a reply that doesn't ping avy may arrive with no
  // text at all; skip it rather than answer a blank.
  if (!render(client, message)) {
    console.log(`[CHAT] ${name}: message for avy had no text, skipped`);
    return;
  }
  if (!underLimit(message.author.id)) {
    console.log(`[CHAT] ${name}: over ${USER_LIMIT} messages a minute, ignored`);
    return;
  }

  const channelId = message.channelId;
  if (waiting.has(channelId)) {
    waiting.set(channelId, message);
    return;
  }
  waiting.set(channelId, null);
  try {
    for (let next = message; next; ) {
      const seenUpTo = await answer(client, next);
      next = waiting.get(channelId);
      waiting.set(channelId, null);
      if (next && next.createdTimestamp <= seenUpTo) next = null;
    }
  } finally {
    waiting.delete(channelId);
  }
}

// Returns the time of the newest message avy had read for this reply (0 if it never got that far).
async function answer(client, message) {
  const started = Date.now();
  let seenUpTo = 0;
  const out = createLineSender(message, stripOwnLabel); // avy shows as typing until it's done

  try {
    const history = await buildHistory(client, message);
    seenUpTo = history.seenUpTo;
    const { usage, cost } = await chat(
      [{ role: 'system', content: getSystemPrompt() }, ...history.turns],
      { onDelta: (chunk) => out.push(chunk) }
    );
    const sent = await out.finish('...');
    addToToday(cost);

    console.log(`[CHAT] ${speakerName(message.author)} in ${message.guild?.name ?? 'dm'}: `
      + `${history.turns.length} turns, ${sent} msgs, ${Date.now() - started}ms, `
      + `tokens in ${usage?.prompt_tokens} (cached ${usage?.prompt_tokens_details?.cached_tokens ?? 0}) `
      + `out ${usage?.completion_tokens}, $${cost.toFixed(6)} `
      + `(today: ${today.replies} replies, $${today.cost.toFixed(6)})`);
  } catch (err) {
    console.warn('[CHAT ERR]', err);
    const why = err.status ?? (err.name === 'TimeoutError' ? 'timeout' : '???');
    await message.channel.send(`error :( (${why})`).catch(() => {});
  } finally {
    out.stop();
  }
  return seenUpTo;
}

module.exports = { handleChat };
