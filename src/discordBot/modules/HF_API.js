const GradioClient = require("./GradioClient.js");

const envDecrypt = require('../../envDecrypt.js');
const HFSpacesSecret = JSON.parse(
    envDecrypt(process.env.avyKey, process.env.HFSpacesSecret)
);

const carousel = HFSpacesSecret.carousel;
const drawClient = new GradioClient({
  baseUrl: "https://krea-krea-2.hf.space",
  apiName: "generate",
  tokens: carousel,
});

module.exports = {
    drawClient,
    carousel,
};
