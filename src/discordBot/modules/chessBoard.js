// Draws a chess position as a PNG for /chess, in a few ms: the board as one SVG string, rendered by resvg.
// Avy attaches it to the move itself, so the picture shows up with the move (an image link made discord
// fetch it from somewhere else after). Pieces: Cburnett's set; labels: DejaVu Sans Bold outlines, so no
// fonts are needed on the host. Both in assets/chess/art.json, credits in LICENSE.md next to it.
const { Resvg } = require('@resvg/resvg-js');
const ART = require('../assets/chess/art.json');

const SQ = 60;                     // px per square, 480px board
const LIGHT = '#f0d9b5', DARK = '#b58863';
const MOVED = 'rgba(155,199,0,0.41)';
const LABEL_EM = 15;               // label font size in px

// the label text as filled outlines (font units are y up, so flip)
function label(text, x, baseline, fill) {
  const k = LABEL_EM / ART.unitsPerEm;
  let out = '', pen = 0;
  for (const ch of text) {
    const g = ART.glyphs[ch];
    out += `<path transform="translate(${(x + pen * k).toFixed(1)},${baseline}) scale(${k},${-k})" d="${g.d}" fill="${fill}"/>`;
    pen += g.adv;
  }
  return out;
}

// board: chess.js board() (rank 8 first); side: 'white' | 'black', the side at the bottom;
// lastMove: { from, to } or null; check: the square of a king in check, or null. -> PNG Buffer
function drawBoard({ board, side, lastMove, check }) {
  const flip = side === 'black';
  const at = (sq) => {
    const f = sq.charCodeAt(0) - 97, r = +sq[1] - 1;
    return flip ? [(7 - f) * SQ, r * SQ] : [f * SQ, (7 - r) * SQ];
  };
  const s = [`<svg xmlns="http://www.w3.org/2000/svg" width="${SQ * 8}" height="${SQ * 8}">`,
    '<defs><radialGradient id="chk"><stop offset="0" stop-color="#ff0000"/><stop offset="0.25" stop-color="#e70000"/>',
    '<stop offset="0.89" stop-color="#a90000" stop-opacity="0"/><stop offset="1" stop-color="#9e0000" stop-opacity="0"/></radialGradient></defs>',
    `<rect width="${SQ * 8}" height="${SQ * 8}" fill="${LIGHT}"/>`];
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) if ((r + f) % 2) s.push(`<rect x="${f * SQ}" y="${r * SQ}" width="${SQ}" height="${SQ}" fill="${DARK}"/>`);
  for (const sq of lastMove ? [lastMove.from, lastMove.to] : []) {
    const [x, y] = at(sq);
    s.push(`<rect x="${x}" y="${y}" width="${SQ}" height="${SQ}" fill="${MOVED}"/>`);
  }
  if (check) { const [x, y] = at(check); s.push(`<rect x="${x}" y="${y}" width="${SQ}" height="${SQ}" fill="url(#chk)"/>`); }

  // ranks down the left edge, files along the bottom, in the other square color
  for (let i = 0; i < 8; i++) {
    const rank = String(flip ? i + 1 : 8 - i), file = String.fromCharCode(flip ? 104 - i : 97 + i);
    s.push(label(rank, 3, i * SQ + 14, i % 2 ? LIGHT : DARK));
    const w = ART.glyphs[file].adv * LABEL_EM / ART.unitsPerEm;
    s.push(label(file, (i + 1) * SQ - w - 3, 8 * SQ - 4, i % 2 ? DARK : LIGHT));
  }

  for (const row of board) for (const p of row) if (p) {
    const [x, y] = at(p.square);
    s.push(`<g transform="translate(${x},${y}) scale(${SQ / 45})">${ART.pieces[p.color + p.type.toUpperCase()]}</g>`);
  }
  s.push('</svg>');
  return new Resvg(s.join(''), { font: { loadSystemFonts: false } }).render().asPng();
}

module.exports = { drawBoard };
