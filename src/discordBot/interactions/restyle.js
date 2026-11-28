// /restyle (slash) and Apps → Restyle (right-click) share this file: both are named "restyle".
const restyle = require("../modules/restyle.js");

module.exports = (interaction) =>
  interaction.isMessageContextMenuCommand() ? restyle.openPicker(interaction) : restyle.slash(interaction);

// the style dropdown and the "type my own" form, custom_id "restyle:<key>"
module.exports.component = restyle.component;
