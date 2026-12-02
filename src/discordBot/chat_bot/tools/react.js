module.exports = {
  schema: {
    description: 'react to the message you are answering with an emoji. use it rarely for fun, not on every message',
    parameters: {
      type: 'object',
      properties: { emoji: { type: 'string', description: 'one emoji' } },
      required: ['emoji'],
    },
  },
  action: true,

  // Reacts to the message avy is answering. Adding a reaction needs the Add Reactions
  // permission but no intent (only receiving reactions would need one).
  run: async ({ emoji }, { message }) => {
    const e = String(emoji ?? '').trim();
    if (!e) return 'no emoji given';
    try {
      await message.react(e);
      return `reacted ${e}`;
    } catch (err) {
      // e.g. Unknown Emoji: a server emoji from somewhere else looks fine but never works
      return `couldn't react with that: ${err.message}`;
    }
  },
};
