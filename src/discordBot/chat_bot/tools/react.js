module.exports = {
  schema: {
    description: 'rarely use to react with an emoji',
    parameters: {
      type: 'object',
      properties: { emoji: { type: 'string', description: 'one emoji' } },
      required: ['emoji'],
    },
  },
  action: true,

  // Reacts to the message avy is answering. Adding a reaction needs the Add Reactions
  // permission but no intent (only receiving reactions would need one). A server emoji from
  // somewhere else looks fine but fails with Unknown Emoji, which runTool hands back.
  run: async ({ emoji }, { message }) => {
    const e = String(emoji ?? '').trim();
    if (!e) return 'no emoji given';
    await message.react(e);
    return `reacted ${e}`;
  },
};
