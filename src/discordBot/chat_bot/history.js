// Turns the recent messages of a channel into chat turns for the model.
//
// Discord is the only record: nothing is stored here but which channels were fetched and
// where each channel's window starts. Without the MessageContent intent, other people's
// server messages arrive with no text unless they @ or reply to avy; those are skipped, and
// the same code sees whole conversations once the intent is back.

// The window starts at a fixed oldest message and grows from KEEP to KEEP + SLACK messages
// before jumping back to KEEP. The start of the prompt then stays identical for SLACK
// messages at a time, which is what the provider's prompt cache needs to keep hitting.
// Sliding by one every turn would change the start, and miss the cache, every time.
const KEEP = 40;
const SLACK = 20;
const FETCH = 100;          // messages fetched the first time avy talks in a channel
const MAX_CHARS = 1000;     // per message, so one wall of text can't eat the prompt

const fetched = new Set();  // channel ids whose recent messages are already in the cache
const anchors = new Map();  // channel id -> id of the oldest message in its window

// avy's name as the model reads it: in "@avy" mentions, and as the "avy: " label it
// sometimes copies from the "name: text" turns and starts its own reply with
const SELF = 'avy';
const ownLabel = new RegExp(`^\\s*${SELF}\\s*:\\s*`, 'i');

// One line of avy's reply, tidied before it's sent: the "avy: " label is cut, and a line
// written as someone else's ("jay: ...") becomes '' so it's left out. When the model skips
// thinking it sometimes echoes the message it's answering that way, on its own line, before
// the real reply. `speakers` are the other people's labels in lowercase, from buildHistory.
function cleanLine(line, speakers) {
  const lower = line.trimStart().toLowerCase();
  if (speakers.some((name) => lower.startsWith(name + ':'))) return '';
  return line.replace(ownLabel, '');
}

// Goes after the persona in the system prompt: how to read the turns built below.
const FORMAT_NOTE = `how this chat works:
- it's a discord group chat. messages come in as "name: message", and several people can be talking.
- reply as ${SELF} only, with no name in front, and never write lines for anyone else.
- each line you write is sent as its own discord message.
- "@name" means someone was mentioned. [image: x] or [file: x] means someone sent something you can't see.`;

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
function render(client, msg) {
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
  if (!fetched.has(channel.id)) {
    fetched.add(channel.id); // also on failure, so a channel avy can't read isn't retried every turn
    await channel.messages.fetch({ limit: FETCH }).catch((err) => {
      console.warn(`[CHAT] couldn't fetch history in ${channel.id}:`, err.message);
    });
  }
  const msgs = [...channel.messages.cache.values()];
  if (!channel.messages.cache.has(trigger.id)) msgs.push(trigger);
  return msgs.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
}

function windowFrom(channelId, items) {
  let start = items.findIndex((x) => x.msg.id === anchors.get(channelId));
  if (start === -1 || items.length - start > KEEP + SLACK) start = Math.max(0, items.length - KEEP);
  anchors.set(channelId, items[start]?.msg.id);
  return items.slice(start);
}

// Chat turns up to now: avy's messages are assistant turns, everyone else's are user turns
// written "name: text". A run of messages from one person becomes one turn. A message that
// waited for its reply gets everything since, avy's own replies included, so it knows what
// it already said.
// Also returns seenUpTo, the time of the newest message read, to tell which messages were
// already in front of avy for this reply, and speakers, the other people's labels in
// lowercase, for cleanLine.
async function buildHistory(client, trigger) {
  const channel = trigger.channel;
  const msgs = await recentMessages(channel, trigger);
  const seenUpTo = msgs.at(-1).createdTimestamp;
  const items = msgs
    .map((msg) => ({ msg, text: render(client, msg) }))
    .filter((x) => x.text);

  const turns = [];
  const speakers = new Set();
  let lastAuthor = null;
  for (const { msg, text } of windowFrom(channel.id, items)) {
    const isAvy = msg.author.id === client.user.id;
    if (msg.author.id === lastAuthor) {
      turns.at(-1).content += '\n' + text;
    } else {
      if (!isAvy) speakers.add(speakerName(msg.author).toLowerCase());
      turns.push(isAvy
        ? { role: 'assistant', content: text }
        : { role: 'user', content: `${speakerName(msg.author)}: ${text}` });
    }
    lastAuthor = msg.author.id;
  }
  return { turns, seenUpTo, speakers: [...speakers] };
}

module.exports = { buildHistory, render, speakerName, cleanLine, FORMAT_NOTE };
