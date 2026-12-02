const envDecrypt = require('../../../envDecrypt.js');
const { mute } = require('../mutes.js');
const { speakerName } = require('../history.js');

// Decrypted on first use, like llm.js's config
let ownerId;
const getOwnerId = () => ownerId ??= process.env.ownerId ? envDecrypt(process.env.avyKey, process.env.ownerId) : '';

module.exports = {
  schema: {
    description: 'stop replying to this person for some minutes',
    parameters: {
      type: 'object',
      properties: { minutes: { type: 'number' } },
      required: ['minutes'],
    },
  },
  action: true,

  // Only ever the person avy is answering: avy only replies to people who ping it, so that's
  // the one doing any spamming, and with a name to pick anyone could get someone else muted
  // ("avy mute mia" worked 3 out of 3 times). Avy's owner can't be muted.
  run: async ({ minutes }, { message }) => {
    const who = speakerName(message.author);
    if (message.author.id === getOwnerId()) return `can't mute ${who}, they own avy`;
    const mins = mute(message.author.id, minutes);
    console.log(`[MUTE] ${who} for ${mins} min`);
    return `not replying to ${who} for ${mins} minutes`;
  },
};
