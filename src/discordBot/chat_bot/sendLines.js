// Sends a streamed reply the way a person types: each finished line goes out as its own
// Discord message while the model is still writing the rest. Short lines wait for the next
// one until the group reaches MIN_CHARS (or a blank line ends it), so "ok" "so" "basically"
// don't each become a message. A ``` code block is held until it closes and sent whole.
// It also shows avy typing from the moment it's created until finish() or stop().
const MIN_CHARS = 40;
// After this many messages the rest of the reply goes out together as one last message, so a
// long answer doesn't flood the channel (a news reply was 13 messages).
const MAX_MESSAGES = 5;
// the model's text never pings anyone: no @everyone, roles or users
const allowedMentions = { parse: [], repliedUser: true };

const isFence = (line) => /^\s*```/.test(line) && (line.match(/```/g) || []).length === 1;

// Cuts text into pieces that fit Discord's 2000 character limit, at a line break when it can.
function pieces(text) {
  const out = [];
  while (text.length > 2000) {
    let cut = text.lastIndexOf('\n', 2000);
    if (cut <= 0) cut = 2000;
    out.push(text.slice(0, cut));
    text = text.slice(cut).replace(/^\n/, '');
  }
  out.push(text);
  return out.filter((p) => p.trim());
}

// `cleanLine` tidies each line outside code blocks before it's used; a line it turns into ''
// is left out.
function createLineSender(message, cleanLine = (line) => line) {
  let pending = '';   // streamed text that hasn't reached a newline yet
  let group = '';     // finished lines waiting to reach MIN_CHARS
  let fence = null;   // an open code block
  let wrote = false;  // whether any line with text made it past cleanLine
  let sent = 0;
  let posts = 0;      // messages handed to send() so far, before any 2000 character split
  let overflow = '';  // lines past the first MAX_MESSAGES - 1 messages, sent together by drain()
  let queued = 0;     // messages waiting their turn to be sent
  let failed = null;
  let queue = Promise.resolve();

  // Discord drops a typing indicator after about 10s, and as soon as avy sends a message
  let typingTimer = setInterval(typing, 8000);
  function typing() {
    if (typingTimer) message.channel.sendTyping().catch(() => {});
  }
  function stop() {
    clearInterval(typingTimer);
    typingTimer = null;
  }
  typing();

  // One message per call while the reply is short; past that, lines pile up in overflow.
  // A blank line is kept inside overflow, where it's the break between paragraphs.
  function post(raw) {
    if (posts < MAX_MESSAGES - 1) {
      if (!raw.trim()) return;
      posts++;
      send(raw);
    } else if (raw.trim() || overflow) {
      overflow = overflow ? overflow + '\n' + raw : raw;
    }
  }
  async function drain() {
    post(group);
    group = '';
    send(overflow);
    overflow = '';
    await queue;
  }

  // Sends run one at a time, in order, without holding up the stream.
  function send(raw) {
    const text = raw.trimEnd();
    if (!text.trim()) return;
    queued++;
    queue = queue.then(async () => {
      queued--;
      if (failed) return;
      try {
        for (const content of pieces(text)) {
          // in servers the first message replies to the ping so it's clear who avy is answering
          if (sent === 0 && message.inGuild()) await message.reply({ content, allowedMentions });
          else await message.channel.send({ content, allowedMentions });
          sent++;
        }
        if (!queued) typing(); // more of the reply may still be streaming in
      } catch (err) {
        failed = err; // reported by finish(), so a failed send never becomes an unhandled rejection
      }
    });
  }

  function takeLine(line) {
    if (fence !== null) {
      fence += '\n' + line;
      if (isFence(line)) { post(fence); fence = null; }
      return;
    }
    if (isFence(line)) {
      post(group);
      group = '';
      fence = line;
      wrote = true;
      return;
    }
    if (line.trim()) {
      line = cleanLine(line);
      if (!line.trim()) return;
      wrote = true;
    }
    group = group ? group + '\n' + line : line;
    if (group.length >= MIN_CHARS || !line.trim()) { post(group); group = ''; }
  }

  return {
    // feed it each streamed chunk
    push(chunk) {
      pending += chunk;
      let nl;
      while ((nl = pending.indexOf('\n')) !== -1) {
        takeLine(pending.slice(0, nl));
        pending = pending.slice(nl + 1);
      }
    },
    // between model calls: ends the line in progress, so the next call's text starts a new one
    endLine() {
      if (pending) takeLine(pending);
      pending = '';
    },
    // sends the lines held back so far and waits until everything is out, so something a
    // tool posts lands after the text written before it
    drain,
    // whether any of the reply so far is worth sending (cleanLine may have dropped it all)
    get wrote() {
      return wrote;
    },
    // after the stream ends: sends whatever's left, waits for every send, and returns how
    // many messages went out. `fallback` is sent if the reply turned out empty.
    async finish(fallback) {
      stop();
      if (pending) takeLine(pending);
      if (fence !== null) post(fence + '\n```'); // the model never closed it
      await drain();
      if (!sent && !failed && fallback) { send(fallback); await queue; }
      if (failed) throw failed;
      return sent;
    },
    // ends the typing indicator without sending anything else, e.g. after an error
    stop,
  };
}

module.exports = { createLineSender, pieces };
