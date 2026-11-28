// /restyle and Apps → Restyle: edit a pic into a preset look, or by a typed instruction.
const { work, findImage, fileData } = require("./imageTools.js");

// Trend-driven looks (Nov 2026). Prompts describe styles rather than name brands or artists.
// Emojis are single code points: discord rejects the whole picker over one it does not recognize.
const PRESETS = [
  { id: "xmas", label: "Christmas PFP", emoji: "🎄", prompt: "Turn this into a cozy Christmas profile picture: give the subject a Santa hat, warm festive lighting and a snowy background with soft bokeh Christmas lights. Keep the subject the same." },
  { id: "toy", label: "Toy figure in a box", emoji: "🧸", prompt: "Turn the subject into a collectible 3D action figure sealed in a retail blister-pack toy box, with clear plastic packaging, a colorful printed cardboard backing and small accessories beside the figure. Studio product photo." },
  { id: "snowglobe", label: "Snow globe", emoji: "🔮", prompt: "Put the subject inside a glass snow globe as a tiny figurine on a wooden base, with snow falling inside the globe and a warm, cozy room softly blurred behind it." },
  { id: "loading", label: "Game loading screen", emoji: "🎮", prompt: "Redraw this as a crime-action video game loading screen illustration: bold ink outlines, cel shading, saturated sunset colors and a stylized poster composition. Keep the pose and the subject recognizable." },
  { id: "film90s", label: "90s film photo", emoji: "📼", prompt: "Make this look like a 1990s 35mm film snapshot: warm faded colors, visible film grain, slight light leaks, direct on-camera flash and an orange date stamp in the bottom corner." },
  { id: "anime", label: "Anime", emoji: "🌸", prompt: "Redraw this as a high-quality anime illustration with clean line art, soft cel shading and a vibrant background. Keep the composition and the subject recognizable." },
  { id: "cartoon3d", label: "3D cartoon", emoji: "🎬", prompt: "Turn this into a still from a modern 3D animated family movie: stylized proportions, big expressive eyes, soft global illumination and a colorful background." },
  { id: "clay", label: "Claymation", emoji: "🧱", prompt: "Turn this into a claymation scene: everything sculpted from plasticine with visible fingerprints and soft studio lighting, like a frame from a stop-motion film." },
  { id: "gothic", label: "Gothic stop-motion", emoji: "🦇", prompt: "Restyle this as a whimsical gothic stop-motion puppet film frame: pale skin, huge dark-ringed eyes, spindly proportions, striped patterns and moody blue-gray moonlight." },
  { id: "plush", label: "Plushie", emoji: "🐻", prompt: "Turn the subject into a soft, fuzzy plush toy with stitched seams and button eyes, sitting on a cozy bed." },
  { id: "sticker", label: "Sticker", emoji: "⭐", prompt: "Turn the subject into a cute die-cut vinyl sticker: simplified cartoon style, bold outlines and a thick white border around the shape, on a plain light gray background." },
  { id: "oil", label: "Oil painting", emoji: "🎨", prompt: "Repaint this as a classical oil painting on canvas with rich visible brushstrokes, dramatic chiaroscuro lighting and an ornate gold frame." },
  { id: "sketch", label: "Pencil sketch", emoji: "📝", prompt: "Redraw this as a detailed graphite pencil sketch on textured off-white paper, with cross-hatching and soft smudged shading." },
  { id: "zombie", label: "Zombie", emoji: "🧟", prompt: "Turn the subject into a cartoony movie-style zombie with greenish-gray skin, messy hair and torn clothes in a foggy night scene. Spooky but not gory." },
];
const byId = Object.fromEntries(PRESETS.map((p) => [p.id, p]));

// Output: input's aspect, long side 1024, multiples of 16 (what the Space wants)
function fitSize(img, long = 1024) {
  if (!img.width || !img.height) return [long, long];
  const scale = long / Math.max(img.width, img.height);
  const side = (n) => Math.max(256, Math.round((n * scale) / 16) * 16);
  return [side(img.width), side(img.height)];
}

// FLUX.3 Klein: ~15s, normal GPU size, and BFL's content filter checks the input, prompt and output.
const FLUX = {
  url: "https://black-forest-labs-flux-3-image-klein.hf.space", api: "generate", auth: true,
  // prompt, refs, mode, seed, randomize, width, height, steps, guidance (base mode only), upsampling (always on)
  data: (img, { prompt }) => [prompt, [{ image: fileData(img), caption: null }], "Distilled (16 steps)", 0, true, ...fitSize(img), 16, 4.0, false],
  out: (o) => o[0],
};
// MiniMax-H3-Image: ~20s, 4MP, reserves a double-cost GPU and has no content filter. Presets only.
const MINIMAX = {
  url: "https://minimaxai-minimax-h3-image.hf.space", api: "generate", auth: true,
  // prompt, refs, aspect, resolution, seed, randomize, enhance (text-to-image only), reasoning effort
  data: (img, { prompt }) => ["Edit <Picture 1>: " + prompt, [{ image: fileData(img), caption: null }], "auto", "4 MP", 0, true, false, "low"],
  out: (o) => o[0],
};

// preset and/or custom text; a typed instruction only ever goes to the filtered Space.
// from: link to the source message, if there is one
function edit(interaction, img, preset, custom, from) {
  custom = (custom || "").trim().slice(0, 400);
  const prompt = [preset?.prompt, custom && (preset ? "Also: " + custom : custom)].filter(Boolean).join(" ");
  const tool = {
    busy: `${preset ? `${preset.emoji} ${preset.label.toLowerCase()}` : "restyling"}...`,
    file: "restyled", ext: "png",
    spaces: custom ? [FLUX] : [FLUX, MINIMAX],
  };
  const footer = [from && `-# ${from}`, custom && `-# "${custom.replace(/\s+/g, " ").slice(0, 150)}"`].filter(Boolean).join("\n");
  return work(interaction, tool, img, { prompt }, footer, `restyle ${preset?.id || "custom"}`);
}

// Right-click → Restyle opens a style picker, so remember which image it was for.
// In memory: a restart just means "right-click it again".
const pending = new Map();
const PENDING_TTL = 30 * 60 * 1000;

function remember(img, from) {
  const now = Date.now();
  for (const [k, v] of pending) if (v.expires < now || pending.size > 500) pending.delete(k);
  const key = now.toString(36) + Math.random().toString(36).slice(2, 6);
  pending.set(key, { img, from, expires: now + PENDING_TTL });
  return key;
}

const picker = (key) => [{
  type: 1,
  components: [{
    type: 3,
    custom_id: `restyle:${key}`,
    placeholder: "pick a style",
    options: [
      ...PRESETS.map((p) => ({ label: p.label, value: p.id, emoji: { name: p.emoji } })),
      { label: "type my own...", value: "custom", emoji: { name: "💬" }, description: "say what to change, like \"give him a santa hat\"" },
    ],
  }],
}];

const promptModal = (key) => ({
  custom_id: `restyle:${key}`,
  title: "restyle",
  components: [{
    type: 1,
    components: [{
      type: 4, custom_id: "prompt", style: 2, label: "what should change?",
      placeholder: "give him a santa hat / make it night time / turn the cat into a lion",
      required: true, max_length: 400,
    }],
  }],
});

// Apps → Restyle
async function openPicker(interaction) {
  const msg = interaction.targetMessage;
  const img = msg && findImage(msg);
  if (!img) return interaction.reply({ content: "no image in that message", ephemeral: true });
  await interaction.reply({ content: "how should i restyle it?", components: picker(remember(img, msg.url)), ephemeral: true });
}

// /restyle image style prompt
async function slash(interaction) {
  const a = interaction.options.getAttachment("image");
  const preset = byId[interaction.options.getString("style")];
  const custom = interaction.options.getString("prompt");
  if (!a?.contentType?.startsWith("image/")) return interaction.reply({ content: "that's not an image", ephemeral: true });
  if (!preset && !custom) return interaction.reply({ content: "pick a style or type what to change", ephemeral: true });
  await edit(interaction, { url: a.url, name: a.name || "image.png", width: a.width, height: a.height }, preset, custom, null);
}

// the picker's dropdown and the "type my own" form
async function component(interaction) {
  const key = interaction.customId.split(":")[1];
  const p = pending.get(key);
  if (!p) return interaction.reply({ content: "that expired, right-click the pic again", ephemeral: true });

  if (interaction.isModalSubmit()) {
    return edit(interaction, p.img, null, interaction.fields.getTextInputValue("prompt"), p.from);
  }
  const choice = interaction.values?.[0];
  if (choice === "custom") return interaction.showModal(promptModal(key));
  if (byId[choice]) return edit(interaction, p.img, byId[choice], null, p.from);
}

const styleChoices = () => PRESETS.map((p) => ({ name: `${p.emoji} ${p.label}`, value: p.id }));

module.exports = { openPicker, slash, component, styleChoices, fitSize, PRESETS };
