const fs = require('node:fs');
const path = require('node:path');

// One file per tool, filename = tool name, exporting { schema, run, action? }.
// Sorted because readdir order isn't guaranteed and the tools are rendered into the start
// of the prompt: a reshuffle would change it and miss the provider's prompt cache.
const tools = Object.fromEntries(
  fs.readdirSync(__dirname)
    .filter((f) => f.endsWith('.js') && f !== 'index.js')
    .sort()
    .map((f) => [path.basename(f, '.js'), require(path.join(__dirname, f))])
);

const TOOLS = Object.entries(tools).map(([name, t]) => ({
  type: 'function',
  function: { name, ...t.schema },
}));

// An action tool does something in discord (like react) and returns nothing the model needs
// to read, so once avy's reply is written there's no reason to go back to the model after it.
const isAction = (name) => Boolean(tools[name]?.action);

// Runs one tool call from the model ({ name, args } with args as the raw JSON string) and
// always resolves to text for the model, even when the call is bad or the tool fails.
// ctx is what a tool gets besides its args: { message }, the message avy is answering.
async function runTool({ name, args }, ctx) {
  const tool = tools[name];
  if (!tool) return `there is no tool called ${name}`;
  let parsed;
  try {
    parsed = JSON.parse(args || '{}');
  } catch {
    return `bad arguments for ${name}: ${args}`;
  }
  try {
    return String(await tool.run(parsed, ctx));
  } catch (err) {
    return `${name} failed: ${err.message}`;
  }
}

module.exports = { TOOLS, isAction, runTool };
