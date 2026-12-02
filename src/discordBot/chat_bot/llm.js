const envDecrypt = require('../../envDecrypt.js');

// endpoint, key and model all live encrypted in the env, so nothing here names the provider.
// Decrypted on first use, not on require: a host missing these vars should still boot,
// with only the chat failing.
let cfg;
function config() {
  cfg ??= {
    endpoint: envDecrypt(process.env.avyKey, process.env.AVYLLM_ENDPOINT),
    auth: envDecrypt(process.env.avyKey, process.env.AVYLLM_AUTH),
    model: envDecrypt(process.env.avyKey, process.env.AVYLLM_MODEL),
  };
  return cfg;
}

// USD per million tokens for the model in AVYLLM_MODEL; change them together
const PRICE = { input: 0.12, cachedInput: 0.012, output: 0.45 };
// a reply takes ~2s; this only catches a provider that hangs, which would otherwise keep
// avy typing, and that channel's reply queue blocked, forever
const TIMEOUT_MS = 60_000;

function costOf(usage) {
  if (!usage) return 0;
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
  return ((usage.prompt_tokens - cached) * PRICE.input + cached * PRICE.cachedInput
    + usage.completion_tokens * PRICE.output) / 1e6;
}

// One chat completion, streamed. `messages` is the usual OpenAI-style array.
// onDelta(chunk) fires for each piece of reply text as it arrives.
// Resolves to { text, usage, cost }, cost in USD; the model's hidden reasoning is dropped.
// Fails with a TimeoutError if the whole reply takes longer than TIMEOUT_MS.
async function chat(messages, { onDelta, maxTokens = 1024 } = {}) {
  const { endpoint, auth, model } = config();
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      accept: 'text/event-stream',
      'content-type': 'application/json',
      authorization: `Bearer ${auth}`,
    },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: maxTokens,
      // this model's template only knows "low" and "high"; anything else means max,
      // which thinks for ~20s. "low" is ~1 reasoning token and answers in ~2s.
      reasoning_effort: 'low',
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS), // covers reading the stream too, not just connecting
  });

  if (!res.ok || !res.body) {
    throw Object.assign(
      new Error(`llm ${res.status}: ${(await res.text()).slice(0, 200)}`),
      { status: res.status }
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let usage = null;

  stream: while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop();

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue; // blank separators, keep-alive comments
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') break stream;

      const json = JSON.parse(payload);
      if (json.error) {
        throw Object.assign(new Error(json.error.message || 'stream error'), { status: json.error.code });
      }
      if (json.usage) usage = json.usage;

      const delta = json.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.content) {
        text += delta.content;
        onDelta?.(delta.content);
      }
    }
  }

  return { text, usage, cost: costOf(usage) };
}

module.exports = { chat };
