// /say: avy reads text out loud
const say = require("../modules/say.js");

module.exports = (interaction) => say.run(interaction);
module.exports.autocomplete = say.autocomplete; // the voice picker
