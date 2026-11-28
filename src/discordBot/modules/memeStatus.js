// Keeps Avy's custom status set to the newest LIMC (Lessons in Meme Culture) video title.
// One small RSS request per hour; the status is only re-sent when the title changes.

const LIMC_FEED = 'https://www.youtube.com/feeds/videos.xml?channel_id=UCaHT88aobpcvRFEuy4v5Clg';
const CHECK_EVERY_MS = 60 * 60 * 1000; // 1 hour
const FALLBACK = 'kya';

let currentStatus = FALLBACK;

function decodeXml(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

async function latestMeme() {
  const res = await fetch(LIMC_FEED, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`feed returned ${res.status}`);
  const xml = await res.text();
  // The feed's first <title> is the channel name, so read the title inside the first <entry>.
  const entry = xml.match(/<entry>([\s\S]*?)<\/entry>/)?.[1];
  const title = entry?.match(/<title>([\s\S]*?)<\/title>/)?.[1];
  if (!title) throw new Error('no entry in feed');
  return decodeXml(title).trim().slice(0, 128); // custom status text max is 128 chars
}

function applyStatus(client) {
  client.user?.setPresence({
    activities: [{ name: 'Custom Status', type: 4, state: currentStatus }],
  });
}

async function refresh(client) {
  try {
    const title = await latestMeme();
    if (title !== currentStatus) {
      currentStatus = title;
      console.log('[MEME STATUS]', currentStatus);
    }
  } catch (err) {
    // YouTube's RSS has occasional 403/404 outages; keep the last status and try again next hour.
    console.log('[MEME STATUS] check failed:', err.message);
  }
  // Re-applied every hour too, so a gateway reconnect that dropped the presence gets fixed.
  applyStatus(client);
}

function startMemeStatus(client) {
  refresh(client);
  setInterval(() => refresh(client), CHECK_EVERY_MS);
}

// the meme in the status right now, or null while it shows the fallback (/video uses this for an empty prompt)
const currentMeme = () => (currentStatus === FALLBACK ? null : currentStatus);

module.exports = { startMemeStatus, currentMeme };
