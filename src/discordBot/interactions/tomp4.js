const { AttachmentBuilder } = require("discord.js");
const { resolve, UserError } = require("../modules/downloadAny.js");

const FALLBACK_LIMIT = 10 * 1024 * 1024; // only if discord leaves out attachment_size_limit
const BUDGET = 64 * 1024 * 1024; // bytes held in memory per command, the box has 512MB

const mb = (n) => (n / 1048576).toFixed(1);

// CDNs sometimes 403 with a tiny error page, and a blind upload would post those bytes as a
// "video". So: check status, retry once, stream with a size cap, refuse web pages.
// -> [Buffer, null] | [null, sizeInBytes] (too big) | [null, 'reason']
async function fetchMedia(url, cap, headers = {}) {
  let err = 'no response';
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, 1500));

    const res = await fetch(url, { headers, signal: AbortSignal.timeout(90000) }).catch((e) => { err = String(e); return null; });
    if (!res) continue;
    if (!res.ok) {
      err = res.status + ' ' + (await res.text().catch(() => '')).slice(0, 200);
      continue;
    }

    const len = Number(res.headers.get('content-length'));
    if (len > cap) { res.body?.cancel?.().catch(() => {}); return [null, len]; }

    const chunks = [];
    let n = 0;
    try {
      for await (const chunk of res.body) {
        n += chunk.length;
        if (n > cap) return [null, n];
        chunks.push(chunk);
      }
    } catch (e) { err = String(e); continue; }

    const buf = Buffer.concat(chunks);
    const type = String(res.headers.get('content-type'));
    if (/^text\/html|json/.test(type) || /^\s*[<{]/.test(buf.subarray(0, 16).toString())) {
      err = 'got a web page instead of media';
      continue;
    }
    return [buf, null];
  }
  return [null, err];
}

module.exports = async (interaction, client) => {
  const input = interaction.options.getString('url');
  if (input == null) { return; }

  await interaction.reply({ content: "downloading..." });
  const limit = interaction.attachmentSizeLimit || FALLBACK_LIMIT;

  let found;
  try {
    found = await resolve(input, { limit });
  } catch (e) {
    console.log("[tomp4] resolve failed:", input, e);
    await interaction.editReply({ content: e instanceof UserError ? e.message : "something broke sorry!\n" + String(e.message || e).slice(0, 300) });
    return;
  }

  const files = [];
  const notes = [];
  let used = 0;
  const stamp = Date.now();
  for (const [i, item] of found.items.entries()) {
    const n = found.items.length > 1 ? ` #${i + 1}` : '';
    const cap = Math.min(limit, BUDGET - used);
    if (cap <= 0) { notes.push(`${item.kind}${n}: ` + item.url); continue; }

    let [buf, failed] = await fetchMedia(item.url, cap, item.headers);
    if (!buf && item.alt) [buf, failed] = await fetchMedia(item.alt, cap, item.headers); // smaller/backup copy

    if (buf) {
      used += buf.length;
      files.push(new AttachmentBuilder(buf, { name: `${stamp}_${i + 1}.${item.ext}` }));
    } else if (typeof failed === 'number') {
      // too big to upload: post the link so discord can at least embed it
      notes.push(`${item.kind}${n} is too big for discord (${mb(failed)}MB), here:\n` + item.url);
    } else {
      notes.push(`${item.kind}${n} download failed: ` + String(failed).slice(0, 200));
    }
  }

  const content = notes.join('\n').slice(0, 2000);
  if (!files.length) {
    await interaction.editReply({ content: content || "nothing to send sorry!" });
    return;
  }

  await interaction.editReply({ content: "sending..." });
  await interaction.editReply({ content, files });
};

module.exports.fetchMedia = fetchMedia;
