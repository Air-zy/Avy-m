// Reaction gifs from gifsnap: free, no key, ~0.4s.
const API = 'https://gifsnap.com/api/v1/gifs/search';
const FETCH = 20; // results to rerank
const SHOW = 5;   // handed to the model, which picks one by its title

const normalize = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

// gifsnap's own order is loose (its top "facepalm" was a sad baby sticker), and titles are
// all there is to go on: the whole phrase in a title counts most, then each of its words,
// then gifsnap's rank.
// `q` is the normalized query, and `words` its words of 2+ letters.
function score(q, words, gif, rank) {
  const title = normalize(gif.title);
  return (title.includes(q) ? 30 : 0) + 4 * words.filter((w) => title.includes(w)).length + (FETCH - rank);
}

// Some results are a /media/<base64> proxy url that 403s anyone but gifsnap's own page, so
// discord can't embed it. The base64 is the real url.
function directUrl(url) {
  const b64 = /\/api\/v1\/media\/([A-Za-z0-9+/=_-]+)/.exec(url)?.[1];
  if (!b64) return url;
  const decoded = Buffer.from(b64, 'base64').toString();
  return /^https?:\/\//.test(decoded) ? decoded : url;
}

module.exports = {
  schema: {
    description: 'find a reaction gif. use it rarely',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },

  run: async ({ query }) => {
    const q = String(query ?? '').trim();
    if (!q) return 'no query given';

    const res = await fetch(`${API}?q=${encodeURIComponent(q)}&page=1&limit=${FETCH}`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return `gif search failed (${res.status})`;
    const gifs = ((await res.json()).data ?? []).filter((g) => g?.url);
    if (!gifs.length) return 'no gifs found';

    const nq = normalize(q);
    const words = nq.split(' ').filter((w) => w.length >= 2);
    const seen = new Set();
    const best = gifs
      .map((gif, i) => ({ gif, url: directUrl(gif.url), score: score(nq, words, gif, i) }))
      .sort((a, b) => b.score - a.score)
      .filter(({ url }) => !seen.has(url) && seen.add(url))
      .slice(0, SHOW);
    // how to post one is said here rather than in the description, so it only costs tokens
    // when a gif is actually searched for
    return 'to post one, put its url alone on a line of your reply:\n'
      + best.map(({ gif, url }) => `${gif.title || 'untitled'} - ${url}`).join('\n');
  },
};
