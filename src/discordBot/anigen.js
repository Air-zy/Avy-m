const HF_API = require('./modules/HF_API.js');

const resolutionOptions = [
  [1024, 1024],
  [1152, 896],
  [896, 1152],
  [1216, 832],
  [1344, 768],
];

const getRandomResolution = (options) => {
  const randomIndex = Math.floor(Math.random() * options.length);
  return options[randomIndex];
};

async function rawGen(body) {
  const resolution = body.resolution || getRandomResolution(resolutionOptions)

  // krea/Krea-2 /generate: 9 positional args, see /gradio_api/info.
  const data = [
    body.input || "",
    "",                   // negative prompt: Turbo ignores it
    "Turbo",
    body.steps || 8,      // 1-50
    body.guidance ?? 0,   // 0-10, Turbo runs without CFG
    resolution[0], resolution[1], // 512-2048, multiples of 16
    body.seed ?? Math.floor(Math.random() * 2 ** 31),
    false,                // randomize seed
  ];

  console.log("drawing:", data[0], "seed", data[7])
  const [image] = await HF_API.drawClient.generate(data);
  const url = image?.url;
  if (!url) throw new Error("rawGen: no image returned");

  const res = await fetch(url);
  if (!res.ok) throw new Error(`rawGen: image fetch ${res.status}`);
  return { msg: Buffer.from(await res.arrayBuffer()) };
}

async function generate(input, upscale = false, opts = {}) {
  if (!input || typeof input !== "string") throw new Error("generate: input prompt required");

  // replacements from your original code
  input = input.replace(/\bavy\b/gi, "1girl, blonde hair, red eyes");
  input = input.replace(/\byou\b/gi, "1girl, blonde hair, red eyes");
  input = input.replace(/\byourself\b/gi, "1girl, blonde hair, red eyes");

  const resolution = getRandomResolution(resolutionOptions);

  // the Space's own Turbo defaults
  const steps = 8;
  const guidance = 0;
  
  const seed = (typeof opts.seed === "number") ? opts.seed : Math.floor(Math.random() * 2 ** 31);

  const body = {
    input: input,
    resolution: resolution,
    steps: steps,
    guidance: guidance,
    seed: seed,
  };

  return await rawGen(body);
}

module.exports = {
  generate,
};
