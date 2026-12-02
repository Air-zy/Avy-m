const { tavily, dailyCap } = require('../tavily.js');

// 20 pages a day is 4 credits, ~120 a month on top of search's ~900
const cap = dailyCap(20);
// the page goes into the prompt, uncached, for the rest of the reply: ~1000 tokens, $0.00012
const MAX_CHARS = 4000;

module.exports = {
  schema: {
    description: 'read a web page',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url'],
    },
  },

  // The API fetches and strips the page on its side, so no url a discord user typed is ever
  // fetched from avy's own network. Sites behind a login or a bot check come back empty.
  // Only pages that were read cost credits.
  run: async ({ url }) => {
    const target = String(url ?? '').trim();
    if (!/^https?:\/\//i.test(target)) return 'give a full url, starting with http';
    if (cap.full()) return `no page reads left today (${cap.perDay} a day)`;

    const data = await tavily('extract', { urls: [target], extract_depth: 'basic', format: 'text' }, 30_000);
    if (!data) return "reading pages isn't set up";
    const text = String(data.results?.[0]?.raw_content ?? '').trim();
    if (!text) return "couldn't read that page, it may be behind a login or a bot check";
    console.log(`[READ] ${target} (${text.length} chars, ${cap.add()} left today)`);

    return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n\n(cut off, the page is longer)` : text;
  },
};
