const { tavily, dailyCap } = require('../tavily.js');

// 30 searches a day is ~900 of the month's 1000 credits
const cap = dailyCap(30);
const MAX_CHARS = 1500; // the results go into the prompt, uncached, for the rest of the reply

module.exports = {
  schema: {
    // a longer "when to use it" description tested no better and cost 30 more tokens
    description: 'search the web',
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
    const q = String(query ?? '').trim();
    if (!q) return 'nothing searched, no query was given';
    if (cap.full()) return `no searches left today (${cap.perDay} a day), answer without one`;

    const data = await tavily('search', { query: q, search_depth: 'fast', max_results: 5, include_answer: true }, 10_000);
    if (!data) return "web search isn't set up";
    console.log(`[SEARCH] "${q}" (${cap.add()} left today)`);

    const results = (data.results ?? []).map((r) => `${r.title} - ${r.url}\n${r.content}`);
    if (!results.length && !data.answer) return 'no results';
    return [data.answer && `answer: ${data.answer}`, ...results].filter(Boolean).join('\n\n').slice(0, MAX_CHARS);
  },
};
