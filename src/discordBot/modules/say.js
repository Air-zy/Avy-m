// /say: Avy reads text out loud as an audio file.
// Normal voices: Microsoft Edge's read-aloud voices through a CPU Space (~1s, no GPU quota).
// That Space uses Edge's unofficial endpoint, so it can break; Qwen3-TTS (GPU) is the backup.
// vibe: describe a voice ("old pirate, gravelly") and Qwen3-TTS designs one (GPU, ~12s).
const fs = require("fs");
const { work } = require("./imageTools.js");

// The Space's dropdown values, exactly ("en-US-AvaNeural - en-US (Female)"): it rejects anything else.
const VOICES = JSON.parse(fs.readFileSync("src/discordBot/json_storage/edge_voices.json"));
const DEFAULT_VOICE = "en-US-AvaMultilingualNeural - en-US (Female)"; // multilingual: reads most languages
const POPULAR = [
  "en-US-AvaMultilingualNeural", "en-US-AndrewMultilingualNeural", "en-US-AnaNeural", "en-US-JennyNeural",
  "en-US-GuyNeural", "en-US-BrianNeural", "en-US-EmmaNeural", "en-GB-SoniaNeural", "en-GB-RyanNeural",
  "en-AU-NatashaNeural", "en-IN-NeerjaNeural", "ja-JP-NanamiNeural", "ko-KR-SunHiNeural", "zh-CN-XiaoxiaoNeural",
  "es-MX-DaliaNeural", "fr-FR-DeniseNeural", "de-DE-TanjaNeural", "pt-BR-FranciscaNeural", "it-IT-ElsaNeural",
  "ru-RU-SvetlanaNeural", "tr-TR-EmelNeural", "ar-SA-ZariyahNeural", "hi-IN-SwaraNeural", "fil-PH-BlessicaNeural",
  "id-ID-GadisNeural",
].map((s) => VOICES.find((v) => v.startsWith(s + " "))).filter(Boolean);

// "standard": "English (United Kingdom)", not "British English", so "uk"/"kingdom" style searches work
const languages = new Intl.DisplayNames(["en"], { type: "language", languageDisplay: "standard" });
const language = (locale) => { try { return languages.of(locale); } catch { return locale; } };

// "ja-JP-NanamiNeural - ja-JP (Female)" -> "Nanami · Japanese (Japan) · female"
function pretty(v) {
  const [, locale, name, gender] = v.match(/^(\w+-\w+(?:-\w+)?)-(\w+?)Neural - .*\((\w+)\)$/) || [];
  if (!name) return v;
  return `${name.replace(/([a-z])([A-Z])/g, "$1 $2")} · ${language(locale)} · ${gender.toLowerCase()}`;
}

// search by voice name, language ("japanese") or code ("ja-JP")
const searchable = new Map(VOICES.map((v) => [v, (v + " " + pretty(v)).toLowerCase()]));

function autocomplete(interaction) {
  const q = String(interaction.options.getFocused() || "").toLowerCase().split(/\s+/).filter(Boolean);
  const hits = q.length
    ? VOICES.filter((v) => q.every((w) => searchable.get(v).includes(w)))
    : POPULAR;
  return interaction.respond(hits.slice(0, 25).map((v) => ({ name: pretty(v), value: v })));
}

// Both TTS Spaces report problems as [null, message] instead of an error
const audioOrThrow = (o) => {
  if (o[0]?.url) return o[0];
  throw new Error(typeof o[1] === "string" ? o[1] : o[1]?.value || "no audio came back");
};

const EDGE = {
  url: "https://innoai-edge-tts-text-to-speech.hf.space", api: "tts_interface",
  data: (_, { text, voice, speed, pitch }) => [text, voice, speed, pitch],
  out: audioOrThrow,
};
const QWEN_DESIGN = {
  url: "https://qwen-qwen3-tts.hf.space", api: "generate_voice_design", auth: true,
  data: (_, { text, vibe }) => [text, "Auto", vibe],
  out: audioOrThrow,
};
const QWEN_PRESET = { // backup for Edge: one of Qwen's own speakers
  url: "https://qwen-qwen3-tts.hf.space", api: "generate_custom_voice", auth: true,
  data: (_, { text }) => [text, "Auto", "Vivian", "", "1.7B"],
  out: audioOrThrow,
};

async function run(interaction) {
  const text = (interaction.options.getString("text") || "").trim();
  const vibe = (interaction.options.getString("vibe") || "").trim().slice(0, 300);
  let voice = interaction.options.getString("voice");
  if (!text) return interaction.reply({ content: "say what?", ephemeral: true });
  if (voice && !VOICES.includes(voice)) {
    // typed instead of picked from the list: take the best match, if any
    const q = voice.toLowerCase().split(/\s+/).filter(Boolean);
    voice = VOICES.find((v) => q.every((w) => searchable.get(v).includes(w)));
    if (!voice) return interaction.reply({ content: "don't know that voice, pick one from the list", ephemeral: true });
  }

  const tool = {
    busy: vibe ? "warming up a new voice..." : "clearing throat...",
    file: "avy_says",
    spaces: vibe ? [QWEN_DESIGN, EDGE] : [EDGE, QWEN_PRESET],
  };
  const extra = {
    text, vibe,
    voice: voice || DEFAULT_VOICE,
    speed: interaction.options.getInteger("speed") ?? 0,
    pitch: interaction.options.getInteger("pitch") ?? 0,
  };
  const footer = vibe ? `-# voice: "${vibe.replace(/\s+/g, " ").slice(0, 150)}"` : `-# ${pretty(extra.voice)}`;
  await work(interaction, tool, null, extra, footer, "say");
}

module.exports = { run, autocomplete, pretty, VOICES, POPULAR };
