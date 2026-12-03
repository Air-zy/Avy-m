const fs = require('fs');
const envDecrypt = require('../envDecrypt.js');
const discordjs = require("discord.js");
const { startMemeStatus } = require("./modules/memeStatus.js");
const {
  Client,
  GatewayIntentBits,
  Partials,
  PermissionsBitField,
  REST,
  Routes
} = discordjs;
const client = new Client({
  // Privileged intents (GuildPresences, GuildMembers, MessageContent) were revoked by Discord.
  // Requesting them makes the gateway refuse the login with "Used disallowed intents" (close code 4014).
  // Only re-add them once the Developer Portal shows them enabled again.
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.DirectMessages,
    // MessageContent only with MESSAGE_CONTENT=1: the test bot has it, Avy's is waiting on
    // review 69913636. Set it on Koyeb once the portal shows it enabled again.
    ...(process.env.MESSAGE_CONTENT === '1' ? [GatewayIntentBits.MessageContent] : []),
  ],
  partials: [
    Partials.Channel,
    Partials.GuildMember
  ]
});

client.on('clientReady', async () => {
  console.log(`[SUCCESS login] ${client.user.tag}!`);

  // Custom status = newest LIMC video title, checked hourly (falls back to "kya")
  startMemeStatus(client);

  // fetch yt-dlp (~40MB) a minute after boot so the first /tomp4 that needs it isn't slow
  setTimeout(() => require('./modules/ytdlp.js').ensure().catch(() => {}), 60000);

  const commands = JSON.parse(fs.readFileSync('src/discordBot/json_storage/discordCmds.json'));
  // /restyle's style choices come from the presets, so the list lives in one place
  const { styleChoices } = require('./modules/restyle.js');
  commands.find(c => c.name === 'restyle').options.find(o => o.name === 'style').choices = styleChoices();
  const rest = new REST({ version: '10' }).setToken(
    envDecrypt(process.env.avyKey, process.env.dToken)
  );
  console.log('[DISCORD BOT] syncing global commands...');
  await rest.put(
    Routes.applicationCommands(client.user.id),
    { body: commands }
  );
})

client.on('interactionCreate', async (interaction) => {
  // dropdowns, buttons and pop-up forms: custom_id "restyle:<key>" goes to interactions/restyle.js's .component
  if (interaction.isStringSelectMenu() || interaction.isButton() || interaction.isModalSubmit()) {
    const name = interaction.customId.split(':')[0];
    if (!/^[a-z_]+$/.test(name)) return;
    try {
      await require(`./interactions/${name}.js`).component?.(interaction, client);
    } catch (error) {
      console.warn(`[DISCORD INTER] component ${interaction.customId} failed:`, error);
    }
    return;
  }

  // option suggestions as you type (/say's voice picker): the command file's .autocomplete
  if (interaction.isAutocomplete()) {
    try {
      await require(`./interactions/${interaction.commandName}.js`).autocomplete?.(interaction);
    } catch (error) {
      console.warn(`[DISCORD INTER] autocomplete for ${interaction.commandName} failed:`, error);
    }
    return;
  }

  if (!interaction.isCommand()) return;
  const commandName = interaction.commandName;
  try {
    // right-click (context menu) commands have names like "Remove background" -> remove_background.js
    const command = require(`./interactions/${commandName.toLowerCase().replace(/ /g, '_')}.js`);
    if (command && typeof command === 'function') {
      await command(interaction, client);
    } else {
      await interaction.reply({
        content: 'cmd exists but (air) is stupid and format it wrong. dm him',
        ephemeral: true
      });
    }
  } catch (error) {
    console.warn(`Command handler for "${commandName}" not found.`, error);

    try {
      if (error && error.stack && error.message) {
        if (interaction.deferred || interaction.replied) {
          await interaction.editReply("```js\nCMD err: " + error + '```');
        } else {
          await interaction.reply("```js\nCMD err: " + error + '```');
        }
      } else {
        await interaction.reply("```js\nCMD err: " + error + '```')
      }
    } catch (err2) {
      console.log('\n[DISCORD INTER ERROR] ', error)
    }
  }
});

client.on('error', error => {
  console.log('[DISCORD BOT] api error:', error);
});

client.on('warn', info => {
  console.log('[DISCORD BOT] api warn:', info);
});

const statusTracker = require('./modules/statusTracker.js')
const ownerId = envDecrypt(process.env.avyKey, process.env.ownerId)
client.on('presenceUpdate', async (oldPresence, newPresence) => {
  let member = newPresence.member;
  //let status = newPresence.clientStatus
  let normal_status = newPresence.status
  if (member.user.bot == false && member.user.id == ownerId) {
    statusTracker.statusUpd(normal_status)
  }
});

const authorized_users = JSON.parse(
  fs.readFileSync("src/discordBot/json_storage/configs.json")
)[0].authorized_users;

client.on('guildCreate', async (guild) => {
  console.log(`[Discord Bot] added/joined to ${guild.name}`);
  for (const userId of authorized_users) {
    const recipient = await client.users.fetch(userId);
    const found_channel = await recipient.createDM();
    found_channel.send("[SYSTEM] avy added to guild: " + guild.id + "\n" + guild.name)
  }
});

//

const onMsgCreate = require('./onMsgCreate.js')
client.on("messageCreate", (message) => onMsgCreate(client, message));

const cmd_funcs = require("./msg_cmds.js");
cmd_funcs.pass_exports(client, discordjs, PermissionsBitField)

async function initStatusTracker() {
  console.log("starting Status Tracker")
  const rowaGuildID = '1359998909384228864';

  const rowaGuild = await client.guilds.fetch(rowaGuildID).catch(() => null);
  if (!rowaGuild) {
    warn("could not find rowaGuild", rowaGuild)
    return
  }

  const member = await rowaGuild.members.fetch(ownerId).catch(() => null);
  const status = member?.presence?.status;

  if (status) {
    statusTracker.statusUpd(status);
  }

  statusTracker.initTracker();
}

const { startRowaTracker } = require("./rowa/rowaTrack.js"); // load ts
const { warn } = require('console');
async function loginAvy() {
  console.log("[STARTED] avy login")
  startRowaTracker(client)
  client.login(envDecrypt(process.env.avyKey, process.env.dToken))
    .catch(err => console.error('[DISCORD BOT] login failed:', err));
  initStatusTracker();
}

module.exports = { loginAvy };
