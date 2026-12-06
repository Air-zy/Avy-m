async function getTotalPlayers(placeId) {
  let totalPlayers = 0;
  let nextPageCursor = null;

  do {
    const url = `https://games.roblox.com/v1/games/128262404314907/servers/Public?sortOrder=Asc&limit=100${nextPageCursor ? `&cursor=${nextPageCursor}` : ''}`;
    const json = await fetch(url);
    const body = await json.json();
    if (body.data) {
      for (const server of body.data) {
        totalPlayers += server.playing;
      }
      nextPageCursor = json.nextPageCursor
    };
  } while (nextPageCursor);

  return totalPlayers;
}

let lastPlrCount = 0
let lastRenameTime = 0;
const COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes

const CHANNEL_ID = "1359998910105522339"; // in the Rowa server, renamed to "<n> playing"

// `clients` is every bot running (bots.js): the rename goes through whichever is in the Rowa
// server, so either bot can be the one there.
async function startRowaTracker(clients) {
  console.log("starting rowa tracker");

  setInterval( async () => {
    const totalPlrs = await getTotalPlayers()
    if (totalPlrs != lastPlrCount && (Date.now() - lastRenameTime > COOLDOWN_MS) ) {
      console.log("rowa plr count: ", totalPlrs)
      
      const client = clients.find((c) => c.channels.cache.has(CHANNEL_ID)) ?? clients[0];
      const found_channel = await client.channels.fetch(CHANNEL_ID);
      await found_channel.setName(`${totalPlrs} playing`);
            
      lastPlrCount = totalPlrs
      lastRenameTime = Date.now();
    }
  }, 60000); // every minute
}

module.exports = { startRowaTracker };