// Every bot account this process runs. avyMain.js adds each one as it starts: usually just
// Avy, plus a second account with the MessageContent intent when dToken2 is set. Both run the
// same code, so the things that two bots in one server would both do check here first.
const { GatewayIntentBits } = require('discord.js');

const clients = [];

const hasContent = (client) => client.options.intents.has(GatewayIntentBits.MessageContent);

const addressedTo = (client, message) => Boolean(client.user) && (
  message.mentions.repliedUser?.id === client.user.id || message.mentions.users.has(client.user.id));

// A message that pings or replies to one of the other bots, and not this one, is that bot's
// to answer. Only matters in a server both are in: there the bot with MessageContent sees the
// text of every message, and would otherwise answer "@avy hi" too.
const othersTurn = (client, message) =>
  !addressedTo(client, message) && clients.some((c) => c !== client && addressedTo(c, message));

// The one bot that forwards a server's messages somewhere else (the Rowa bridge), so nothing
// goes out twice. With both bots there it's the one with MessageContent: the other only gets
// the text of messages that ping it.
function bridgeFor(guildId) {
  const here = clients.filter((c) => c.guilds.cache.has(guildId));
  return here.find(hasContent) ?? here[0];
}

module.exports = { clients, othersTurn, bridgeFor };
