const envDecrypt = require('../../../envDecrypt.js');

// The search API's free plan: 1000 searches a month, no pay-as-you-go, so running out only
// makes searches fail. This cap spreads the month out, so one person spamming questions
// can't use it all up in an afternoon. Resets at midnight UTC.
const PER_DAY = 30;
const today = { day: '', count: 0 };
const MAX_CHARS = 1500; // the results go into the prompt, uncached, for the rest of the reply

// Decrypted on first use, like llm.js's config. A host without the key still boots, and the
// tool just says it isn't set up.
let key;
const getKey = () => key ??= process.env.TAVILY_KEY ? envDecrypt(process.env.avyKey, process.env.TAVILY_KEY) : '';

module.exports = {
  schema: {
    description: 'search the web. use it for facts that change over time or that you might not know (news, weather, scores, prices), not for things you already know',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },

  // An API rather than a scrape: DuckDuckGo's html/lite endpoints answer 200 with a CAPTCHA
  // page now. `fast` depth is one credit and returns snippets already cut down to the
  // relevant part, plus a short answer.
  run: async ({ query }) => {
    if (!getKey()) return "web search isn't set up";
    const q = String(query ?? '').trim();
    if (!q) return 'nothing searched, no query was given';

    const day = new Date().toISOString().slice(0, 10);
    if (today.day !== day) Object.assign(today, { day, count: 0 });
    if (today.count >= PER_DAY) return `no searches left today (${PER_DAY} a day), answer without one`;

    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${getKey()}` },
      body: JSON.stringify({ query: q, search_depth: 'fast', max_results: 5, include_answer: true }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return `search failed (${res.status})`;
    today.count++;
    console.log(`[SEARCH] "${q}" (${PER_DAY - today.count} left today)`);

    const data = await res.json();
    const results = (data.results ?? []).map((r) => `${r.title} - ${r.url}\n${r.content}`);
    if (!results.length && !data.answer) return 'no results';
    return [data.answer && `answer: ${data.answer}`, ...results].filter(Boolean).join('\n\n').slice(0, MAX_CHARS);
  },
};
