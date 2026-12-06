// /ask: one question for avy's chatbot, answered publicly (lives in chat_bot/ask.js)
const { ask } = require('../chat_bot/ask.js');

module.exports = (interaction) => ask(interaction);
