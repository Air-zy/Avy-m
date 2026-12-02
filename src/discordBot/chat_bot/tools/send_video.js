const search = require('../../modules/videoSearch.js');
const { cooldown, pick, queued, CAP } = require('../../interactions/video.js');

// discord's upload limit for a server without boosts, and for DMs
const UPLOAD_LIMIT = 10 << 20;

module.exports = {
  schema: {
    description: 'send a short video about something, only when asked',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },
  action: true,

  // What /video does, posted in the chat: the same search, the same 15s cooldown per person,
  // and the same one-at-a-time queue, shared with /video (it downloads up to 15MB on a 512MB
  // box). Avy posts the video itself, as an mp4 or a link discord plays, so the model never
  // has to copy a url.
  run: async ({ query }, { message }) => {
    const q = search.canon(String(query ?? '')).slice(0, 100);
    if (!q) return 'no query given';
    const wait = cooldown(message.author.id);
    if (wait) return `${message.author.displayName} has to wait ${wait}s for another video`;

    const job = queued(() => pick(q, {
      channelId: message.channelId,
      cap: Math.min(UPLOAD_LIMIT, CAP),
      who: `chat ${message.author.id}`,
    }));
    if (!job) return "busy finding someone else's video, try again in a minute";
    const got = await job;
    if (got.error) return got.error;

    await message.channel.send({ content: got.post.content, files: got.post.files || [], allowedMentions: { parse: [] } });
    return `sent a ${got.c.platform} video${got.c.author ? ` by @${got.c.author}` : ''} about "${q}"`;
  },
};
