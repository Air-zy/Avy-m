// Apps → Transcribe: Whisper large-v3 on a voice message or audio file (and videos, when it can).
// Whisper detects the language itself and writes it in that language.
const { work } = require("./imageTools.js");

const MEDIA_NAME = /\.(ogg|oga|opus|mp3|m4a|wav|flac|aac|webm|mp4|mov)$/i;
const MAX_SECONDS = 15 * 60; // the Spaces hold a GPU for 60s; whisper gets through ~15 min in that
const MAX_BYTES = 50 * 1024 * 1024;

function findMedia(msg) {
  for (const a of msg.attachments?.values() || []) {
    if (/^(audio|video)\//.test(a.contentType || "") || MEDIA_NAME.test(a.name || "")) {
      return { url: a.url, name: a.name || "audio.ogg", duration: a.duration, size: a.size, video: /^video\//.test(a.contentType || "") || /\.(mp4|mov|webm)$/i.test(a.name || "") };
    }
  }
  return null;
}

const fileData = (m) => ({ path: m.url, url: m.url, orig_name: m.name, meta: { _type: "gradio.FileData" } });
const textOrThrow = (o) => { if (typeof o[0] === "string") return o[0]; throw new Error("no transcript came back"); };

const TOOL = {
  busy: "listening...",
  text: true,
  file: "transcript",
  empty: "*(couldn't hear any words)*",
  spaces: [
    { url: "https://hf-audio-whisper-large-v3.hf.space", api: "transcribe_1", auth: true, data: (m) => [fileData(m), "transcribe"], out: textOrThrow },
    { url: "https://openai-whisper.hf.space", api: "predict", auth: true, data: (m) => [fileData(m), "transcribe"], out: textOrThrow },
  ],
};

async function run(interaction) {
  const msg = interaction.targetMessage;
  const media = msg && findMedia(msg);
  if (!media) return interaction.reply({ content: "no voice message or audio in that message", ephemeral: true });
  if (media.duration > MAX_SECONDS || media.size > MAX_BYTES) {
    return interaction.reply({ content: "that's too long for me to listen to (15 min max)", ephemeral: true });
  }

  // Whisper's audio loader chokes on some mp4s (it reads them from a pipe), and the Space only says "ValueError"
  const tool = media.video
    ? { ...TOOL, explain: (e) => /ValueError/.test(e.message) ? "couldn't get the audio out of that video sorry, try a voice message or audio file" : null }
    : TOOL;
  await work(interaction, tool, media, undefined, `-# ${msg.url}`, "transcribe");
}

module.exports = { run, findMedia };
