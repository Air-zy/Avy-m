// /chess [side]: the chat plays Cynical (air's engine, on its own server) as one team. Anyone who can see the
// board can move. The game lives in the message itself (moves in the embed, side in the footer), so restarts
// don't lose it: every click replays the moves with chess.js, checks the move, and edits the message.
// The board picture is lichess's fen.gif, so discord fetches it and nothing gets uploaded.
const { MessageFlags } = require('discord.js');
const { Chess } = require('chess.js');
const envDecrypt = require('../../envDecrypt.js');

const THINK_MS = 1000;
const log = (...a) => console.log('[chess]', ...a);

// ---------- the engine ----------
// url + key live encrypted in the env (CYNICAL_URL, CYNICAL_KEY); decrypted on first use so a host
// without them still boots
let cfg;
const config = () => (cfg ??= {
  url: envDecrypt(process.env.avyKey, process.env.CYNICAL_URL),
  key: envDecrypt(process.env.avyKey, process.env.CYNICAL_KEY),
});

// The whole game goes every time: Cynical reads the team's strength from its moves. The same game id + a longer
// move list keeps its hash tables warm on the server; from the start position its opening book answers at once.
async function engineMove(moves, gameId) {
  const { url, key } = config();
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ moves, movetime: THINK_MS, ...(gameId && { game: gameId }) }),
    signal: AbortSignal.timeout(45_000), // it runs one search at a time, up to 8 wait
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status === 503 ? "it's busy" : `${res.status} ${data.error || ''}`.trim());
  if (!data.bestmove) throw new Error(`no move (${data.gameOver || 'no reason'})`);
  return data;
}

const tripped = (e) => (e.name === 'TimeoutError' ? 'took too long' : e.cause ? "can't reach it" : e.message).slice(0, 100);

// "+0.6" / "mate in 3", from Cynical's side
function evalLine(r) {
  const s = r.score || {};
  const v = s.mate != null ? (s.mate > 0 ? `mate in ${s.mate}` : `getting mated in ${-s.mate}`)
    : s.cp != null ? `${s.cp >= 0 ? '+' : ''}${(s.cp / 100).toFixed(1)}` : '?';
  return `\n-# Cynical thinks it's ${v} for itself · ${r.book ? 'from its opening book' : `depth ${r.depth}`}`;
}

// ---------- the game, read back from the message ----------
const footer = (side, resigned) => `Cynical47 · ${THINK_MS / 1000}s a move · the team plays ${side}${resigned ? ' · the team resigned' : ''}`;

function movetext(sans) {
  return sans.map((san, i) => (i % 2 ? ` ${san}` : `${i ? ' ' : ''}${i / 2 + 1}. ${san}`)).join('');
}

// -> { chess, side, resigned }, or null when the message isn't a board this file can read
function readGame(message) {
  const e = message?.embeds?.[0];
  const side = /team plays (white|black)/.exec(e?.footer?.text || '')?.[1];
  if (!side) return null;
  const chess = new Chess();
  try {
    for (const t of (e.description || '').split(/\s+/)) if (t && !/^\d+\.$/.test(t)) chess.move(t);
  } catch { return null; }
  return { chess, side, resigned: /resigned/.test(e.footer.text) };
}

// the result line, or null while the game goes on
function ending({ chess, side, resigned }) {
  if (resigned) return 'the team resigned. gg Cynical';
  if (chess.isCheckmate()) return chess.turn() === side[0] ? 'checkmate. Cynical wins 💀' : 'CHECKMATE!! the chat beat Cynical 🎉';
  if (chess.isStalemate()) return 'stalemate, draw';
  if (chess.isInsufficientMaterial()) return 'draw, not enough pieces left to mate';
  if (chess.isThreefoldRepetition()) return 'draw by repetition';
  if (chess.isDrawByFiftyMoves()) return 'draw, 50 moves with no capture or pawn move';
  return null;
}

// ---------- the message ----------
const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const row = (...components) => ({ type: 1, components });
const button = (custom_id, label, style, emoji) => ({ type: 2, custom_id, label, style, ...(emoji && { emoji: { name: emoji } }) });

function option(m) {
  const what = m.flags.includes('k') ? 'castle kingside' : m.flags.includes('q') ? 'castle queenside'
    : `${NAMES[m.piece]} ${m.from} → ${m.to}${m.captured ? `, takes the ${NAMES[m.captured]}` : ''}${m.promotion ? `, becomes a ${NAMES[m.promotion]}` : ''}`;
  return { label: m.san, value: m.lan, description: what };
}

// Every legal move, in up to 4 dropdowns of 25: pawns / knights + bishops / rooks + queen / king when they fit,
// otherwise piece by piece packed together, otherwise just the list cut in 4 (over 100 legal moves never
// happens in a real game, and "type a move" still takes any move)
function moveMenus(chess) {
  const ply = chess.history().length;
  const moves = chess.moves({ verbose: true });
  const of = (pieces) => moves.filter((m) => pieces.includes(m.piece));
  let menus = ['p', 'nb', 'rq', 'k'].map(of).filter((g) => g.length);
  if (menus.some((g) => g.length > 25)) {
    menus = [];
    for (const g of [...'pnbrqk'].map(of).filter((g) => g.length)) {
      const last = menus.at(-1);
      if (last && last.length + g.length <= 25) last.push(...g);
      else for (let i = 0; i < g.length; i += 25) menus.push(g.slice(i, i + 25));
    }
  }
  if (menus.length > 4) {
    const all = moves.slice(0, 100), n = Math.ceil(all.length / 4);
    menus = [0, 1, 2, 3].map((i) => all.slice(i * n, i * n + n)).filter((g) => g.length);
  }
  return menus.map((g, i) => row({
    type: 3,
    custom_id: `chess:mv:${ply}:${i}`,
    placeholder: `${[...new Set(g.map((m) => NAMES[m.piece]))].join(' / ')} moves`,
    options: g.map(option),
  }));
}

function boardEmbed({ chess, side, resigned }) {
  const last = chess.history({ verbose: true }).at(-1);
  const img = `https://lichess1.org/export/fen.gif?fen=${encodeURIComponent(chess.fen())}&color=${side}${last ? `&lastMove=${last.lan}` : ''}`;
  return {
    title: `the chat (${side}) vs Cynical`,
    description: movetext(chess.history()) || undefined,
    image: { url: img },
    footer: { text: footer(side, resigned) },
    color: 0xb58863,
  };
}

// The whole message for this game. The buttons follow from the game: over -> rematch, the team's turn ->
// the move menus, Cynical's turn (its last try failed) -> poke it.
function view(game, status, { thinking = false, confirm = false } = {}) {
  const { chess, side } = game;
  const ply = chess.history().length;
  const resign = button(`chess:resign:${ply}`, 'resign', 4, '🏳️');
  let components;
  if (thinking) components = [];
  else if (ending(game)) components = [row(button(`chess:again:${side}`, 'rematch', 1, '🔁'))];
  else if (confirm) components = [row(button(`chess:resign_yes:${ply}`, 'yes, resign', 4), button(`chess:resign_no:${ply}`, 'nvm', 2))];
  else if (chess.turn() === side[0]) components = [...moveMenus(chess), row(button(`chess:type:${ply}`, 'type a move', 2, '⌨️'), resign)];
  else components = [row(button(`chess:poke:${ply}`, 'poke Cynical', 1, '👉'), resign)];
  return { content: status.slice(0, 2000), embeds: [boardEmbed(game)], components, allowedMentions: { parse: [] } };
}

const typeModal = (ply) => ({
  custom_id: `chess:typed:${ply}`,
  title: 'your move',
  components: [row({
    type: 4, custom_id: 'move', style: 1, label: 'move',
    placeholder: 'e4, Nf3, O-O, exd5, e7e8q...', required: true, max_length: 12,
  })],
});

// "e4", "nf3", "0-0", "e2e4", "e7e8=Q"... -> the legal move it means, or null (also when it could mean two)
function parseMove(chess, text) {
  const legal = chess.moves({ verbose: true });
  const lan = text.toLowerCase().replace(/[\s\-x]/g, '');
  const key = (s) => s.replace(/[0o]/g, 'O').replace(/[\s+#!?x=:\-]/g, '');
  const loose = legal.filter((m) => key(m.san).toLowerCase() === key(text).toLowerCase());
  return legal.find((m) => m.lan === lan) || legal.find((m) => key(m.san) === key(text)) || (loose.length === 1 ? loose[0] : null);
}

// ---------- turns ----------
const ephemeral = (interaction, content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
const lanMove = (lan) => ({ from: lan.slice(0, 2), to: lan.slice(2, 4), promotion: lan[4] });

// Cynical's turn, after the message already says it's thinking. `lead` starts the status line.
async function cynicalTurn(interaction, game, gameId, lead) {
  const { chess } = game;
  let r, m;
  try {
    r = await engineMove(chess.history({ verbose: true }).map((x) => x.lan), gameId);
    m = chess.move(lanMove(r.bestmove));
  } catch (e) {
    log(`engine (${gameId || 'new game'}):`, e.message);
    return interaction.editReply(view(game, `${lead}Cynical tripped (${tripped(e)}), poke it to try again`));
  }
  const end = ending(game);
  if (end) log(`${gameId}: ${end}`);
  return interaction.editReply(view(game, `${lead}Cynical: **${m.san}**${end ? `\n${end}` : evalLine(r)}`));
}

async function teamMove(interaction, game, lan) {
  const { chess, side } = game;
  if (chess.turn() !== side[0]) return ephemeral(interaction, "it's Cynical's turn, poke it");
  let m;
  try { m = chess.move(lanMove(lan)); } catch { return ephemeral(interaction, "that's not a legal move here, pick again"); }
  const by = `<@${interaction.user.id}> played **${m.san}**`;
  const end = ending(game);
  if (end) {
    log(`avy-${interaction.message.id}: ${end}`);
    return interaction.update(view(game, `${by}\n${end}`));
  }
  await interaction.update(view(game, `${by} · Cynical is thinking...`, { thinking: true }));
  return cynicalTurn(interaction, game, `avy-${interaction.message.id}`, `${by} · `);
}

async function start(interaction, side) {
  const game = { chess: new Chess(), side };
  log(`new game, team plays ${side}, from user ${interaction.user.id}`);
  if (side === 'white') return interaction.reply(view(game, 'new game! anyone here can move, pick from the menus 👇'));
  await interaction.reply(view(game, 'new game! Cynical plays white, thinking...', { thinking: true }));
  return cynicalTurn(interaction, game, null, '');
}

// ---------- discord ----------
module.exports = async (interaction) => {
  let side = interaction.options.getString('side') || 'white';
  if (side === 'random') side = Math.random() < 0.5 ? 'white' : 'black';
  return start(interaction, side);
};

// custom_id "chess:<action>:<ply>": the ply the board was at when it was drawn, so a click on an old
// board (or two people clicking at once) can't land on the new one
const busy = new Set(); // message ids with a move going in
module.exports.component = async (interaction) => {
  const [, action, arg] = interaction.customId.split(':');
  if (action === 'again') return start(interaction, arg === 'black' ? 'black' : 'white');

  const game = readGame(interaction.message);
  if (!game) return ephemeral(interaction, "can't read this board anymore, start a new /chess");
  const ply = game.chess.history().length;
  if (ending(game)) return ephemeral(interaction, "this game's over, hit rematch");
  if (Number(arg) !== ply) return ephemeral(interaction, 'the board moved on, pick again from the new one');

  const id = interaction.message.id;
  if (busy.has(id)) return ephemeral(interaction, 'hold up, a move is already going in');
  busy.add(id);
  try {
    if (action === 'mv') return await teamMove(interaction, game, interaction.values[0]);
    if (action === 'type') return await interaction.showModal(typeModal(ply));
    if (action === 'typed') {
      const text = interaction.fields.getTextInputValue('move').trim();
      const m = parseMove(game.chess, text);
      if (!m) return await ephemeral(interaction, `"${text.slice(0, 20)}" isn't a legal move here (or it could mean two moves)`);
      return await teamMove(interaction, game, m.lan);
    }
    if (action === 'poke') {
      if (game.chess.turn() === game.side[0]) return await ephemeral(interaction, "it's the team's move, not Cynical's");
      await interaction.update(view(game, 'Cynical is thinking...', { thinking: true }));
      return await cynicalTurn(interaction, game, `avy-${id}`, '');
    }
    if (action === 'resign') return await interaction.update(view(game, 'resign for the whole chat? 😳', { confirm: true }));
    if (action === 'resign_no') return await interaction.update(view(game, 'ok, still playing'));
    if (action === 'resign_yes') {
      game.resigned = true;
      log(`avy-${id}: resigned by ${interaction.user.id}`);
      return await interaction.update(view(game, `<@${interaction.user.id}> resigned for the team. gg Cynical`));
    }
  } finally {
    busy.delete(id);
  }
};
