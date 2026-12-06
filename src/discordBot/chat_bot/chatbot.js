const envDecrypt = require('../../envDecrypt.js');
const { chat } = require('./llm.js');
const { buildHistory, render, speakerName, cleanLine, FORMAT_NOTE } = require('./history.js');
const { createLineSender } = require('./sendLines.js');
const { TOOLS, isAction, runTool } = require('./tools/index.js');
const { isMuted } = require('./mutes.js');

// model calls per reply, at most; each tool round trip is one more (~1.7s, ~$0.00003)
const MAX_CALLS = 3;

// A line that's a tool call written out as text ("mute(5)", "[react: 👁️]"): when the model
// skips thinking it sometimes writes the call down as well as making it. Left out of the reply.
const toolCallText = new RegExp(`^\\s*\\[?\\s*(${TOOLS.map((t) => t.function.name).join('|')})\\s*[(:]`, 'i');

// avy's persona lives encrypted in the env, followed by the note on how the chat works.
// Built on first use, like llm.js's config, so a host without the var still boots.
// Ends with today's date: the model doesn't know it, and would search for last year's news.
// It changes once a day (UTC), so the prompt cache misses once a day.
let persona;
function getSystemPrompt() {
  persona ??= envDecrypt(process.env.avyKey, process.env.SYSTEM_PROMPT).trim() + '\n\n' + FORMAT_NOTE;
  const date = new Date().toLocaleDateString('en-US',
    { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
  return `${persona}\n- today is ${date}.`;
}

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
  return today;
}

// Real people only: in DMs, when they @ avy or say its name, or when they reply to one of
// avy's messages (ping on or off). @everyone and role pings don't count.
// The name ("bro avy wake up") only works with the MessageContent intent: without it, a
// server message's text is blank unless it pings or replies to avy.
const NAME = /\bavy\b/i; // a word on its own, so "heavy" doesn't count
function shouldRespond(client, message) {
  if (message.author.bot || message.system) return false;
  if (!message.inGuild()) return true; // a DM
  if (message.mentions.repliedUser?.id === client.user.id) return true;
  if (NAME.test(message.content)) return true;
  return message.mentions.has(client.user, { ignoreEveryone: true, ignoreRoles: true, ignoreRepliedUser: true });
}

// One reply at a time per channel, so two replies never stream into each other. A message
// that comes in meanwhile isn't dropped: the newest one waits, and when the current reply
// is out avy answers it with fresh history, which has everything said in between. If it had
// already reached avy before that reply was written, the reply covered it and it's dropped.
// Per bot as well: with two bots in one channel, each keeps its own queue.
const waiting = new Map(); // "bot id:channel id" -> newest message waiting for a reply (null: none yet)

async function handleChat(client, message) {
  if (!shouldRespond(client, message)) return;

  const name = speakerName(message.author);
  // Without the MessageContent intent, a reply that doesn't ping avy may arrive with no
  // text at all; skip it rather than answer a blank.
  if (!render(client, message)) {
    console.log(`[CHAT] ${name}: message for avy had no text, skipped`);
    return;
  }
  if (isMuted(message.author.id)) {
    console.log(`[CHAT] ${name}: muted, ignored`);
    return;
  }
  if (!underLimit(message.author.id)) {
    console.log(`[CHAT] ${name}: over ${USER_LIMIT} messages a minute, ignored`);
    return;
  }

  const key = `${client.user.id}:${message.channelId}`;
  if (waiting.has(key)) {
    waiting.set(key, message);
    return;
  }
  waiting.set(key, null);
  try {
    for (let next = message; next; ) {
      const seenUpTo = await answer(client, next);
      next = waiting.get(key);
      waiting.set(key, null);
      if (next && next.createdTimestamp <= seenUpTo) next = null;
    }
  } finally {
    waiting.delete(key);
  }
}

// Returns the time of the newest message avy had read for this reply (0 if it never got that far).
async function answer(client, message) {
  const started = Date.now();
  let seenUpTo = 0;
  let echoes = []; // filled in once the history is read, before any text arrives
  // avy shows as typing until it's done
  const out = createLineSender(message, (line) => (toolCallText.test(line) ? '' : cleanLine(line, echoes)));

  try {
    const history = await buildHistory(client, message);
    ({ seenUpTo, echoes } = history);
    const messages = [{ role: 'system', content: getSystemPrompt() }, ...history.turns];
    const total = { calls: 0, in: 0, cached: 0, out: 0, cost: 0 };
    const used = []; // tool calls, for the log

    // The model can ask for tools; avy runs them, hands back the results and asks again,
    // up to MAX_CALLS times. A last call that still asks for tools is left at that.
    for (let n = 1; n <= MAX_CALLS; n++) {
      const { text, calls, usage, cost } = await chat(messages, { tools: TOOLS, onDelta: (chunk) => out.push(chunk) });
      out.endLine();
      total.calls++;
      total.in += usage?.prompt_tokens ?? 0;
      total.cached += usage?.prompt_tokens_details?.cached_tokens ?? 0;
      total.out += usage?.completion_tokens ?? 0;
      total.cost += cost;
      if (!calls.length || n === MAX_CALLS) break;

      messages.push({
        role: 'assistant',
        content: text || null,
        tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })),
      });
      await out.drain(); // what avy wrote before the call goes out before anything a tool posts
      for (const call of calls) {
        const result = await runTool(call, { message });
        used.push(`${call.name}(${call.args.slice(0, 60)})`);
        messages.push({ role: 'tool', tool_call_id: call.id, content: result });
      }
      // Only action tools (like react) and the reply already written: asking again would only
      // get a second reply tacked on, often a made-up one.
      if (out.wrote && calls.every((c) => isAction(c.name))) break;
    }
    const sent = await out.finish('...');
    addToToday(total.cost);

    console.log(`[CHAT] ${speakerName(message.author)} in ${message.guild?.name ?? 'dm'}: `
      + `${history.turns.length} turns, ${total.calls} calls, tools ${used.join(' ') || '-'}, `
      + `${sent} msgs, ${Date.now() - started}ms, `
      + `tokens in ${total.in} (cached ${total.cached}) out ${total.out}, $${total.cost.toFixed(6)} `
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

// /ask (ask.js) shares these: the same persona, per-person limit, daily totals and filters
module.exports = { handleChat, getSystemPrompt, underLimit, USER_LIMIT, addToToday, toolCallText, MAX_CALLS };
