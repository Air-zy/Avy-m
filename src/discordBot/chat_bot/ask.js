// /ask <question>: avy answers one question, in a public reply. The model sees the persona
// and the question only, no chat history. A slash command always carries its text, so this
// works the same with or without the MessageContent intent.
const { MessageFlags } = require('discord.js');
const { chat } = require('./llm.js');
const { speakerName, cleanLine } = require('./history.js');
const { pieces } = require('./sendLines.js');
const { TOOLS, runTool } = require('./tools/index.js');
const { isMuted } = require('./mutes.js');
const { getSystemPrompt, underLimit, USER_LIMIT, addToToday, toolCallText, MAX_CALLS } = require('./chatbot.js');

// Only the tools that feed the answer. react, mute and send_video act on the chat message
// avy is answering, and here there isn't one.
const ASK_TOOLS = TOOLS.filter((t) => ['web_search', 'read_page'].includes(t.function.name));
const allowedMentions = { parse: [] }; // neither the question nor the answer pings anyone

const isFence = (line) => /^\s*```/.test(line) && (line.match(/```/g) || []).length === 1;

// The chat's line filters, run over the whole answer at once: a tool call written out as
// text, an echo of the question and the "avy: " label are cut, and lines left blank by
// that are dropped. Code blocks are left alone.
function tidy(text, echoes) {
  const out = [];
  let fence = false;
  for (const line of text.split('\n')) {
    if (isFence(line)) fence = !fence;
    else if (!fence && line.trim()) {
      const kept = toolCallText.test(line) ? '' : cleanLine(line, echoes);
      if (kept.trim()) out.push(kept);
      continue;
    }
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const ephemeral = (interaction, content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });

async function ask(interaction) {
  const question = interaction.options.getString('question', true).trim();
  const user = interaction.user;
  const name = speakerName(user);
  if (isMuted(user.id)) return ephemeral(interaction, "you're muted rn, try again later");
  // shared with the chat: one limit for everywhere a person talks to avy
  if (!underLimit(user.id)) return ephemeral(interaction, `slow down (${USER_LIMIT} a minute)`);

  await interaction.deferReply();
  const started = Date.now();
  const turn = `${name}: ${question}`;
  const messages = [{ role: 'system', content: getSystemPrompt() }, { role: 'user', content: turn }];
  const total = { calls: 0, in: 0, cached: 0, out: 0, cost: 0 };
  const used = []; // tool calls, for the log
  const texts = [];

  try {
    // same loop as the chat's, minus streaming: the answer goes out whole at the end
    for (let n = 1; n <= MAX_CALLS; n++) {
      const { text, calls, usage, cost } = await chat(messages, { tools: ASK_TOOLS });
      if (text) texts.push(text);
      total.calls++;
      total.in += usage?.prompt_tokens ?? 0;
      total.cached += usage?.prompt_tokens_details?.cached_tokens ?? 0;
      total.out += usage?.completion_tokens ?? 0;
      total.cost += cost;
      if (!calls.length || n === MAX_CALLS) break;

      messages.push({
        role: 'assistant',
        content: text || null,
        tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })),
      });
      for (const call of calls) {
        const result = await runTool(call, {});
        used.push(`${call.name}(${call.args.slice(0, 60)})`);
        messages.push({ role: 'tool', tool_call_id: call.id, content: result });
      }
    }

    const answer = tidy(texts.join('\n'), [turn.toLowerCase()]) || '...';
    const [first, ...rest] = pieces(`> ${question}\n${answer}`);
    await interaction.editReply({ content: first, allowedMentions });
    for (const part of rest) await interaction.followUp({ content: part, allowedMentions });

    const day = addToToday(total.cost);
    const where = interaction.guild?.name ?? (interaction.guildId ? 'a server' : 'dm');
    console.log(`[ASK] ${name} in ${where}: ${total.calls} calls, tools ${used.join(' ') || '-'}, `
      + `${1 + rest.length} msgs, ${Date.now() - started}ms, `
      + `tokens in ${total.in} (cached ${total.cached}) out ${total.out}, $${total.cost.toFixed(6)} `
      + `(today: ${day.replies} replies, $${day.cost.toFixed(6)})`);
  } catch (err) {
    console.warn('[ASK ERR]', err);
    const why = err.status ?? (err.name === 'TimeoutError' ? 'timeout' : '???');
    await interaction.editReply({ content: `error :( (${why})`, allowedMentions }).catch(() => {});
  }
}

module.exports = { ask };
