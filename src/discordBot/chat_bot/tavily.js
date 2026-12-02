const envDecrypt = require('../../envDecrypt.js');

// The web API behind web_search and read_page. Its free plan is 1000 credits a month with
// no pay-as-you-go, so running out only makes calls fail. A search is 1 credit, and reading
// pages is 1 credit per 5.
// Lives outside tools/ because every file in there is loaded as a tool.

// Decrypted on first use, like llm.js's config: a host without the key still boots, and
// the tools just say they aren't set up.
let key;
const getKey = () => key ??= process.env.TAVILY_KEY ? envDecrypt(process.env.avyKey, process.env.TAVILY_KEY) : '';

// POSTs `body` to one endpoint ('search', 'extract') and resolves to the parsed JSON, or to
// null when there's no key. Throws when the API answers with an error status.
async function tavily(endpoint, body, timeoutMs) {
  if (!getKey()) return null;
  const res = await fetch(`https://api.tavily.com/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${getKey()}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`the web api answered ${res.status}`);
  return res.json();
}

// Caps a tool at `perDay` uses a day (UTC), so one person can't burn the month's credits in
// an afternoon. Check full() before a call; add() after one that cost credits returns how
// many are left today.
function dailyCap(perDay) {
  let day = '';
  let count = 0;
  const roll = () => {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) { day = today; count = 0; }
  };
  return {
    perDay,
    full: () => { roll(); return count >= perDay; },
    add: () => { roll(); count++; return perDay - count; },
  };
}

module.exports = { tavily, dailyCap };
