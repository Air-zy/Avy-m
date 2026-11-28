// Right-click image tools: Apps → Remove background / Describe image / Pixelate / Upscale.
// A message context menu hands us the whole target message, so these work without the
// Message Content intent, and in DMs and group chats when Avy is user-installed.
//
// Each tool lists its Spaces in order and falls through when one breaks. They do break:
// hf-applications' background remover died with a dtype bug the day this was written.
// Inputs go in as the image's Discord URL; the Space downloads it, nothing is uploaded from here.
const fs = require("fs");
const GradioClient = require("./GradioClient.js");
const { fetchMedia } = require("../interactions/tomp4.js");

const imgnamewatermark = JSON.parse(fs.readFileSync("src/discordBot/json_storage/configs.json"))[0].img_name_stamp;
const FALLBACK_LIMIT = 10 * 1024 * 1024; // only if discord leaves out attachment_size_limit
const DEADLINE = 12 * 60 * 1000; // interaction tokens die at 15 min, leave room to post

// The token rides along with every request, so only Spaces run by HF or the model's own lab
// get it (auth: true). The CPU Spaces use no GPU quota and don't need it.
let tokens;
function carousel() {
  if (!tokens) {
    try { tokens = require("./HF_API.js").carousel || []; }
    catch (e) { console.warn("[imageTools] no HF tokens:", e.message); tokens = []; }
  }
  return tokens;
}

const fileData = (img) => ({ path: img.url, url: img.url, orig_name: img.name, meta: { _type: "gradio.FileData" } });
const longSide = (img) => Math.max(img.width || 0, img.height || 0);

const TOOLS = {
  remove_background: {
    busy: "removing background...",
    file: "nobg", ext: "png",
    spaces: [
      // RMBG 3.0: [before/after slider, transparent PNG]
      { url: "https://briaai-bria-rmbg-3-0.hf.space", api: "text", auth: true, data: (img) => [img.url], out: (o) => o[1] },
      // BiRefNet, the same model in both. The HF copy is the one that broke.
      { url: "https://not-lain-background-removal.hf.space", api: "png", data: (img) => [fileData(img)], out: (o) => o[0] },
      { url: "https://hf-applications-background-removal.hf.space", api: "png", auth: true, data: (img) => [fileData(img)], out: (o) => o[0] },
    ],
  },
  describe_image: {
    busy: "looking...",
    text: true,
    spaces: [
      // CPU, about 15s. Florence-2-large is a bit better but takes ~50s.
      { url: "https://prithivmlmods-florence-2-image-caption.hf.space", api: "describe_image", data: (img) => [fileData(img), "Florence-2-base"], out: (o) => o[0] },
    ],
  },
  pixelate: {
    busy: "pixelating...",
    file: "pixel", ext: "webp",
    spaces: [
      // CPU, 2-25s. It shrinks anything over 1024px first, and pixel size 8 looks right at 800px.
      {
        url: "https://nocrypt-pixelization.hf.space", api: "predict",
        data: (img) => [fileData(img), Math.min(16, Math.max(4, Math.round(Math.min(longSide(img) || 600, 1024) / 100))), true],
        out: (o) => o[0],
      },
    ],
  },
  upscale: {
    busy: "upscaling...",
    file: "upscaled", ext: "png",
    // Output is PNG, and past ~2560px it stops fitting under discord's upload limit
    check: (img) => longSide(img) > 1280 ? `that's already ${img.width}×${img.height}, any bigger and discord won't take it` : null,
    spaces: [
      // [[bicubic, upscaled], summary]. Creativity 4 is the Space's default.
      {
        url: "https://kandinskylab-kandinsky-imagesr-2-0-demo.hf.space", api: "enhance", auth: true,
        data: (img) => [fileData(img), longSide(img) && longSide(img) <= 640 ? 4 : 2, 4],
        out: (o) => o[0]?.[1],
      },
    ],
  },
};

const IMAGE_NAME = /\.(png|jpe?g|webp|gif|avif|bmp)$/i;

// First image in the message: attachments, then embeds (link previews, tenor), then stickers.
function findImage(msg) {
  for (const a of msg.attachments?.values() || []) {
    if (a.contentType?.startsWith("image/") || IMAGE_NAME.test(a.name || "")) {
      return { url: a.url, name: a.name || "image.png", width: a.width, height: a.height };
    }
  }
  for (const e of msg.embeds || []) {
    const m = e.image || e.thumbnail;
    if (m?.url) return { url: m.proxyURL || m.url, name: "image.png", width: m.width, height: m.height };
  }
  for (const s of msg.stickers?.values() || []) {
    if (s.format !== 3) return { url: s.url, name: "sticker.png", width: 320, height: 320 }; // 3 = lottie, not an image
  }
  return null;
}

const clients = new Map();
function clientFor(s) {
  const key = `${s.url}/${s.api}`;
  if (!clients.has(key)) {
    clients.set(key, new GradioClient({ baseUrl: s.url, apiName: s.api, tokens: s.auth ? carousel() : [] }));
  }
  return clients.get(key);
}

// -> a gradio FileData (.url) for image tools, a string for text tools.
// extra goes to each Space's data(), e.g. the prompt for /restyle.
async function callTool(tool, img, extra) {
  const deadline = Date.now() + DEADLINE;
  let lastErr;
  for (const s of tool.spaces) {
    const client = clientFor(s);
    try {
      const out = await client.generate(s.data(img, extra), { signal: AbortSignal.timeout(Math.max(1000, deadline - Date.now())) });
      const result = s.out(out);
      if (tool.text ? typeof result !== "string" : !result?.url) throw new Error("the space returned nothing");
      return result;
    } catch (e) {
      lastErr = e;
      client.fn = null; // the Space may have restarted with new endpoint ids, so look them up again next time
      console.warn(`[imageTools] ${s.url}/${s.api} failed:`, e.message);
      // a Space's content filter said no: don't shop the request around to one without a filter
      if (BLOCKED.test(e.message) || Date.now() >= deadline) break;
    }
  }
  throw lastErr;
}

const BLOCKED = /content filter/i;

function friendly(e) {
  const m = String(e?.message || e);
  if (BLOCKED.test(m)) return "the ai's content filter said nope to that one";
  if (/quota|runs limit/i.test(m)) return "out of gpu juice for now, try again later";
  if (e?.name === "TimeoutError") return "the ai took too long, try again later";
  return "something broke sorry!\n" + m.slice(0, 300);
}

// No pings: prompts and captions are user-controlled or model-made text.
const quiet = { allowedMentions: { parse: [] } };

// Replaces the "working..." reply with the result: text, or the image fetched from the Space.
async function post(interaction, tool, result, footer) {
  if (tool.text) {
    const text = result.trim() || tool.empty || "no idea tbh";
    if (text.length <= 1900) {
      await interaction.editReply({ ...quiet, content: `${text}\n${footer}` });
    } else { // long transcripts go in a file instead of being cut off
      await interaction.editReply({ ...quiet, content: `${text.slice(0, 300)}...\n${footer}`, files: [{ attachment: Buffer.from(text), name: `${tool.file || "text"}.txt` }] });
    }
    return;
  }

  const limit = interaction.attachmentSizeLimit || FALLBACK_LIMIT;
  const [buf, failed] = await fetchMedia(result.url, limit);
  if (!buf) {
    await interaction.editReply({
      ...quiet,
      content: typeof failed === "number"
        ? `too big for discord (${(failed / 1048576).toFixed(1)}MB), grab it before it expires:\n${result.url}`
        : "couldn't download the result: " + String(failed).slice(0, 200),
    });
    return;
  }
  // no fixed ext (audio can come back as mp3 or wav): take the Space's
  const ext = tool.ext || result.url.match(/\.(\w{2,4})$/)?.[1] || "bin";
  const stamp = /^(png|jpe?g|webp|gif)$/i.test(ext) ? imgnamewatermark : "";
  await interaction.editReply({
    ...quiet,
    content: footer,
    files: [{ attachment: buf, name: `${tool.file}${stamp}.${ext}` }],
  });
}

// reply "working...", run the tool, post what came back (or a readable error)
async function work(interaction, tool, img, extra, footer, label) {
  await interaction.reply({ ...quiet, content: tool.busy });
  try {
    await post(interaction, tool, await callTool(tool, img, extra), footer);
  } catch (e) {
    console.error(`[imageTools] ${label} failed:`, e);
    await interaction.editReply({ ...quiet, content: tool.explain?.(e) || friendly(e) }).catch(() => {});
  }
}

async function run(interaction, key) {
  const tool = TOOLS[key];
  const msg = interaction.targetMessage;
  const img = msg && findImage(msg);
  if (!img) return interaction.reply({ content: "no image in that message", ephemeral: true });

  const nope = tool.check?.(img);
  if (nope) return interaction.reply({ content: nope, ephemeral: true });

  await work(interaction, tool, img, undefined, `-# ${msg.url}`, key);
}

module.exports = { run, work, findImage, fileData, TOOLS };
