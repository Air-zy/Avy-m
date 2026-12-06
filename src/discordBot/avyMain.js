const fs = require('fs');
const envDecrypt = require('../envDecrypt.js');
const discordjs = require("discord.js");
const { startMemeStatus } = require("./modules/memeStatus.js");
const { clients } = require('./bots.js');
const {
  Client,
  GatewayIntentBits,
  Partials,
  PermissionsBitField,
  Routes
} = discordjs;

// The bot accounts this process runs, all from this same code. Only the ones whose token is
// in the env log in, so locally (or on a host without dToken2) it's just the one.
// Discord took Avy's privileged intents away and denied the review (69913636). Requesting an
// intent the Developer Portal doesn't have on makes Discord refuse the login ("Used disallowed
// intents", close code 4014), so each account asks only for what its portal has.
const BOTS = [
  // Avy, the big verified one. MessageContent only with MESSAGE_CONTENT=1, for a local test
  // bot that has it.
  { tokenVar: 'dToken', privileged: process.env.MESSAGE_CONTENT === '1' ? ['MessageContent'] : [] },
  // A second, smaller account for the servers that need privileged intents: under 10k users its
  // portal switches can be on (all three are). Same commands and chat as Avy. Presences and
  // members are only for the status tracker below, and cheap in its few small servers.
  { tokenVar: 'dToken2', privileged: ['MessageContent', 'GuildPresences', 'GuildMembers'] },
];

function slashCommands() {
  const commands = JSON.parse(fs.readFileSync('src/discordBot/json_storage/discordCmds.json'));
  // /restyle's style choices come from the presets, so the list lives in one place
  const { styleChoices } = require('./modules/restyle.js');
  commands.find(c => c.name === 'restyle').options.find(o => o.name === 'style').choices = styleChoices();
  return commands;
}

const authorized_users = JSON.parse(
  fs.readFileSync("src/discordBot/json_storage/configs.json")
)[0].authorized_users;

const onMsgCreate = require('./onMsgCreate.js')
const cmd_funcs = require("./msg_cmds.js");
cmd_funcs.pass_exports(discordjs, PermissionsBitField)

// One bot account: its own client, with every handler. Things that should happen once no
// matter how many bots run are in loginAvy instead.
function startBot(tokenVar, token, privileged) {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.DirectMessages,
      ...privileged.map((name) => GatewayIntentBits[name]),
    ],
    partials: [
      Partials.Channel,
      Partials.GuildMember
    ]
  });
  clients.push(client);

  client.on('clientReady', async () => {
    console.log(`[SUCCESS login] ${client.user.tag}!`);

    // Custom status = newest LIMC video title, checked hourly (falls back to "kya")
    startMemeStatus(client);

    console.log(`[DISCORD BOT] syncing global commands for ${client.user.tag}...`);
    await client.rest.put(
      Routes.applicationCommands(client.user.id),
      { body: slashCommands() }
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

  client.on('guildCreate', async (guild) => {
    console.log(`[Discord Bot] ${client.user.tag} added/joined to ${guild.name}`);
    for (const userId of authorized_users) {
      const recipient = await client.users.fetch(userId);
      const found_channel = await recipient.createDM();
      found_channel.send(`[SYSTEM] ${client.user.username} added to guild: ` + guild.id + "\n" + guild.name)
    }
  });

  client.on("messageCreate", (message) => onMsgCreate(client, message));

  client.login(token)
    .catch(err => console.error(`[DISCORD BOT] ${tokenVar} login failed:`, err));
  return client;
}

const statusTracker = require('./modules/statusTracker.js')
const ownerId = envDecrypt(process.env.avyKey, process.env.ownerId)

async function initStatusTracker(client) {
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
  const tokens = new Set();
  // one line per token either way, so the host's logs show which bots should be online
  for (const { tokenVar, privileged } of BOTS) {
    if (!process.env[tokenVar]) {
      console.log(`[DISCORD BOT] ${tokenVar} not set, skipped`);
      continue;
    }
    let token;
    try {
      token = envDecrypt(process.env.avyKey, process.env[tokenVar]);
    } catch (err) {
      // a broken second token shouldn't take the first bot down with it
      console.error(`[DISCORD BOT] ${tokenVar} couldn't be decrypted, skipped: ${err.message}`);
      continue;
    }
    // the same account logged in twice would answer everything twice
    if (tokens.has(token)) {
      console.warn(`[DISCORD BOT] ${tokenVar} is a bot that's already logging in, skipped`);
      continue;
    }
    tokens.add(token);
    console.log(`[DISCORD BOT] ${tokenVar} logging in${privileged.length ? ` (with ${privileged.join(', ')})` : ''}`);
    startBot(tokenVar, token, privileged);
  }

  // The rest runs once, not per bot, on the first one (Avy).
  const main = clients[0];
  if (!main) return console.error('[DISCORD BOT] no bot token in the env');

  // Your online status comes from presences, which need the GuildPresences intent: the status
  // tracker runs on the bot that has it (the second one), else on the first, where it only
  // ever logs offline. It starts once that bot is in, so the presences it got on login are
  // already cached.
  const watcher = clients.find((c) => c.options.intents.has(GatewayIntentBits.GuildPresences)) ?? main;
  watcher.on('presenceUpdate', (oldPresence, newPresence) => {
    if (newPresence.userId === ownerId) statusTracker.statusUpd(newPresence.status)
  });
  watcher.once('clientReady', () => initStatusTracker(watcher));

  startRowaTracker(clients)

  // fetch yt-dlp (~40MB) a minute after boot so the first /tomp4 that needs it isn't slow
  setTimeout(() => require('./modules/ytdlp.js').ensure().catch(() => {}), 60000);
}

module.exports = { loginAvy };
