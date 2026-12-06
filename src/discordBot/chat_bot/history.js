// Turns the recent messages of a channel into chat turns for the model.
//
// Discord is the only record: nothing is stored here but which channels were fetched and
// where each channel's window starts. Without the MessageContent intent, other people's
// server messages arrive with no text unless they @ or reply to avy; those are skipped, and
// the same code sees whole conversations once the intent is back.
const { isVideoPost } = require('../interactions/video.js');

// The window starts at a fixed oldest message and grows from KEEP to KEEP + SLACK messages
// before jumping back to KEEP. The start of the prompt then stays identical for SLACK
// messages at a time, which is what the provider's prompt cache needs to keep hitting.
// Sliding by one every turn would change the start, and miss the cache, every time.
const KEEP = 40;
const SLACK = 20;
const FETCH = 100;          // messages fetched the first time avy talks in a channel
const MAX_CHARS = 1000;     // per message, so one wall of text can't eat the prompt

// Both keyed "bot id:channel id": each bot has its own message cache, and with two bots in
// one channel (bots.js) they read it differently.
const fetched = new Set();  // channels whose recent messages are already in that bot's cache
const anchors = new Map();  // key -> id of the oldest message in the channel's window

// avy's name as the model reads it: in "@avy" mentions, and as the "avy: " label it
// sometimes copies from the "name: text" turns and starts its own reply with
const SELF = 'avy';
const ownLabel = new RegExp(`^\\s*${SELF}\\s*:\\s*`, 'i');
// what render() writes for things the model can't see, plus "[sent a video]", which the model
// copied when avy's own video posts were shown that way
const MARKER = /\[(image|file|sticker): [^\]]*\]|\[sent a video\]/i;

// One line of avy's reply, tidied before it's sent: the "avy: " label is cut, and so is a
// copy of someone's message. When the model skips thinking it sometimes starts its reply by
// echoing the message it's answering as it read it ("jay: @avy yo hows ur day going"), or
// without the name ("@avy yo hows ur day going"), usually on its own line, sometimes with
// the real reply after it on the same line.
// A line that was only an echo comes back blank, and the line sender leaves it out.
// A line with one of the MARKERs ("[file: x.mp4]", "[sent a video]") is a fake post: avy
// can't attach anything by writing it, so the whole line comes back blank too.
// `echoes` are the other people's lines as the model read them, lowercase, from buildHistory.
function cleanLine(line, echoes) {
  if (MARKER.test(line)) return '';
  const text = line.trimStart();
  const lower = text.toLowerCase();
  // whole words only, so a short message like "jay: k" can't eat the start of "jay: keep it down"
  const echo = echoes.find((e) => lower.startsWith(e) && !/\S/.test(lower[e.length] ?? ' '));
  return (echo ? text.slice(echo.length).trimStart() : line).replace(ownLabel, '');
}

// Goes after the persona in the system prompt: how to read the turns built below.
// Kept short (~65 tokens): a wordier 92-token version tested no better.
// The emoji line is there because having tools at all makes the model emoji-happy: an emoji
// in 1 of 4 replies before tools, 6 of 10 after, ~1 of 10 with the line.
const FORMAT_NOTE = `discord group chat. messages come as "name: message".
- reply as ${SELF} only, no name in front, never write lines for others.
- each line you write is sent as its own message.
- [image: x] or [file: x] is something you cant see.
- almost never use emojis.`;

function speakerName(user) {
  // NFKC turns 𝓯𝓪𝓷𝓬𝔂 letters back into plain ones
  return user.displayName.normalize('NFKC') + (user.bot ? ' [bot]' : '');
}

// "<@123> hi <#456> <:pog:789>" -> "@avy hi #general :pog:"
// Only uses data the message itself carries (plus channel names), so a message renders the
// same on every turn: a nickname turning up in the member cache later can't change it and
// break the prompt cache. That's why this isn't discord.js's cleanContent.
function readableText(client, msg) {
  return msg.content
    .replace(/<@!?(\d+)>/g, (m, id) => {
      if (id === client.user.id) return '@' + SELF;
      const user = msg.mentions.users.get(id);
      return user ? '@' + speakerName(user) : m;
    })
    .replace(/<@&(\d+)>/g, (m, id) => {
      const role = msg.mentions.roles.get(id);
      return role ? '@' + role.name : '@role';
    })
    .replace(/<#(\d+)>/g, (m, id) => {
      const channel = client.channels.cache.get(id);
      return channel?.name ? '#' + channel.name : '#channel';
    })
    .replace(/<a?:(\w+):\d+>/g, ':$1:')
    .trim();
}

// One message as the model reads it, or '' if there's nothing to read.
// A video avy posted (with send_video or /video) is left out. Whatever stands for it in
// avy's own turns gets copied: shown the post, the model wrote it out as text to fake another
// video, and shown "[sent a video]" it wrote that instead of calling the tool (3 of 4 times).
function render(client, msg) {
  if (msg.author.id === client.user.id && isVideoPost(msg.content)) return '';
  let text = readableText(client, msg);
  const replyTo = msg.mentions.repliedUser;
  if (replyTo && replyTo.id !== client.user.id && msg.author.id !== client.user.id) {
    text = `@${speakerName(replyTo)} ${text}`;
  }
  for (const a of msg.attachments.values()) {
    text += ` [${a.contentType?.startsWith('image/') ? 'image' : 'file'}: ${a.name}]`;
  }
  for (const s of msg.stickers.values()) text += ` [sticker: ${s.name}]`;
  return text.trim().slice(0, MAX_CHARS);
}

// Oldest first. The first call per channel fetches; after that discord.js keeps
// channel.messages.cache current from the gateway (new, edited and deleted messages).
async function recentMessages(channel, trigger) {
  const key = `${channel.client.user.id}:${channel.id}`;
  if (!fetched.has(key)) {
    fetched.add(key); // also on failure, so a channel avy can't read isn't retried every turn
    await channel.messages.fetch({ limit: FETCH }).catch((err) => {
      console.warn(`[CHAT] couldn't fetch history in ${channel.id}:`, err.message);
    });
  }
  const msgs = [...channel.messages.cache.values()];
  if (!channel.messages.cache.has(trigger.id)) msgs.push(trigger);
  return msgs.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
}

function windowFrom(key, items) {
  let start = items.findIndex((x) => x.msg.id === anchors.get(key));
  if (start === -1 || items.length - start > KEEP + SLACK) start = Math.max(0, items.length - KEEP);
  anchors.set(key, items[start]?.msg.id);
  return items.slice(start);
}

// Chat turns up to now: avy's messages are assistant turns, everyone else's are user turns
// written "name: text". A run of messages from one person becomes one turn, with the same
// message sent several times in a row written once, as "hi (x3)". A message that
// waited for its reply gets everything since, avy's own replies included, so it knows what
// it already said.
// Also returns seenUpTo, the time of the newest message read, to tell which messages were
// already in front of avy for this reply, and echoes, the other people's lines as the model
// read them ("name: line") in lowercase, for cleanLine.
async function buildHistory(client, trigger) {
  const channel = trigger.channel;
  const msgs = await recentMessages(channel, trigger);
  const seenUpTo = msgs.at(-1).createdTimestamp;
  const items = msgs
    .map((msg) => ({ msg, text: render(client, msg) }))
    .filter((x) => x.text);

  const turns = [];
  const echoes = new Set();
  // as "name: line", and without the name too for lines that @ avy: avy never @s itself, so
  // a real reply can't start with one of those
  const addEchoes = (name, text) => {
    const who = name.toLowerCase();
    for (const line of text.split('\n').map((l) => l.trim().toLowerCase()).filter(Boolean)) {
      echoes.add(`${who}: ${line}`);
      if (line.includes('@' + SELF)) echoes.add(line);
    }
  };
  let lastAuthor = null;
  let lastText = null; // the run's latest message, and how many times in a row it was sent
  let repeats = 1;
  let unrepeated = ''; // the turn's content up to that message, before any "(xN)"
  for (const { msg, text } of windowFrom(`${client.user.id}:${channel.id}`, items)) {
    const isAvy = msg.author.id === client.user.id;
    const name = speakerName(msg.author);
    if (!isAvy) addEchoes(name, text);
    const turn = turns.at(-1);
    if (msg.author.id === lastAuthor && !isAvy && text === lastText) {
      // the same message again: "hi (x3)" rather than three lines of it. Not for avy's own
      // turns, so the model doesn't pick up writing "(x3)" itself.
      turn.content = `${unrepeated} (x${++repeats})`;
      addEchoes(name, `${text} (x${repeats})`);
      continue;
    }
    if (msg.author.id === lastAuthor) {
      turn.content += '\n' + text;
    } else {
      turns.push(isAvy
        ? { role: 'assistant', content: text }
        : { role: 'user', content: `${name}: ${text}` });
    }
    lastAuthor = msg.author.id;
    lastText = text;
    repeats = 1;
    unrepeated = turns.at(-1).content;
  }
  // longest first, so a message that starts with a shorter one is cut whole
  return { turns, seenUpTo, echoes: [...echoes].sort((a, b) => b.length - a.length) };
}

module.exports = { buildHistory, render, speakerName, cleanLine, FORMAT_NOTE };
