// What each slash command and button does.

import { MAX_PLAYERS, MIN_GAMES_FOR_AVERAGE, type Game, type LeaderBy, type Player, type Store } from "./db";
import {
  ResponseType, button, displayName, followUp, getChannelId, getUser, readOptions, reply, resolvedName, row, select, updateMessage,
  type Interaction, type Reply,
} from "./discord";
import { hold, joinParty, leaveParty, openParty, quit, roll, score, standings, startParty, startSolo, type GameCtx, type Outcome } from "./game";
import { drawCard } from "./image";
import { CATEGORIES, DIE_FACES, ROLLS_PER_TURN, TURNS, allowedCategories, boxesFilled, pointsFor, totals } from "./rules";

export interface Ctx extends GameCtx {
  interaction: Interaction;
  /** Run a job after the reply is sent (like a public announcement). */
  later: (task: () => Promise<unknown>) => void;
}

const private_ = (content: string, opts: Parameters<typeof reply>[1] = {}) => reply(content, { ...opts, ephemeral: true });

/** Post the outcome's announcements in the channel. */
function announce(ctx: Ctx, o: Outcome): void {
  for (const text of o.announce) ctx.later(() => followUp(ctx.interaction, text));
}

const who = (i: Interaction) => {
  const u = getUser(i);
  return { id: u.id, name: displayName(u, i) };
};

// ---------- Your card: picture, dice buttons, Roll, and the score menu ----------

const openBoardButton = () => button("open", "Open board", 2, { emoji: "🎲" });

export function standingsLine(players: Player[], game: Game): string {
  if (game.mode !== "party") return "";
  const parts = players
    .filter((p) => p.status !== "quit")
    .map((p) => ({ p, total: totals(p.card, p.dicey_bonus).total }))
    .sort((a, b) => b.total - a.total)
    .map(({ p, total }) => `${p.name} ${total}${p.status === "done" ? " ✅" : ` (${boxesFilled(p.card)}/${TURNS})`}`);
  return parts.length ? `Standings: ${parts.join(" · ")}` : "";
}

/** The private message you play from. */
export async function panel(store: Store, game: Game, player: Player, note = ""): Promise<{ content: string; components: unknown[]; files: Reply["files"] }> {
  const done = player.status !== "playing" || game.status !== "active";
  const t = totals(player.card, player.dicey_bonus);
  const lines: string[] = [];
  if (note) lines.push(note);
  lines.push(
    done
      ? `**Dicey** · final score **${t.total}**`
      : `**Dicey** · Turn ${boxesFilled(player.card) + 1} of ${TURNS} · ${player.rolls ? `Roll ${player.rolls} of ${ROLLS_PER_TURN}` : "Press Roll to start your turn"} · Score **${t.total}**`,
  );
  if (game.mode === "party") {
    const line = standingsLine(await store.players(game.id), game);
    if (line) lines.push(line);
  }
  const picture = drawCard({ name: player.name, dice: player.dice, held: player.held, rolls: player.rolls, card: player.card, diceyBonuses: player.dicey_bonus, done });
  const files = [{ name: "dicey.png", data: picture }];
  if (done) return { content: lines.join("\n"), components: [row(openBoardButton())], files };

  const rolled = player.rolls > 0;
  const canHold = rolled && player.rolls < ROLLS_PER_TURN;
  const dice = player.dice.map((d, i) =>
    button(`hold:${game.id}:${i}`, rolled ? `${DIE_FACES[d]} ${d}` : "?", player.held[i] && rolled ? 1 : 2, {
      disabled: !canHold,
      emoji: player.held[i] && rolled ? "🔒" : undefined,
    }),
  );
  const left = ROLLS_PER_TURN - player.rolls;
  const rollLabel = !rolled ? "Roll" : left ? `Roll again (${left} left)` : "No rolls left";
  const components: unknown[] = [
    row(...dice),
    row(button(`roll:${game.id}`, rollLabel, 3, { disabled: left === 0, emoji: "🎲" }), openBoardButton()),
  ];
  if (rolled) {
    const options = allowedCategories(player.card, player.dice).map((k) => ({
      label: `${CATEGORIES.find((c) => c.key === k)!.name}: ${pointsFor(player.card, k, player.dice)}`,
      value: k,
    }));
    components.push(row(select(`score:${game.id}`, "Score this roll in…", options)));
  }
  lines.push(rolled ? (canHold ? "-# Tap dice to hold them, then roll again, or pick a box to score." : "-# Pick a box to score.") : "");
  return { content: lines.filter(Boolean).join("\n"), components, files };
}

async function panelReply(ctx: Ctx, game: Game, player: Player, note = ""): Promise<Reply> {
  const p = await panel(ctx.store, game, player, note);
  return private_(p.content, { components: p.components, files: p.files });
}

async function panelUpdate(ctx: Ctx, game: Game, player: Player, note = ""): Promise<Reply> {
  const p = await panel(ctx.store, game, player, note);
  return updateMessage(p.content, { components: p.components, files: p.files });
}

// ---------- Party lobby ----------

export async function lobbyMessage(store: Store, game: Game): Promise<{ content: string; components: unknown[] }> {
  const players = await store.players(game.id);
  const host = players.find((p) => p.user_id === game.host_id);
  if (game.status === "cancelled") return { content: `~~Dicey party~~ closed.`, components: [] };
  if (game.status === "lobby") {
    return {
      content: [
        `🎲 **${host?.name ?? "Someone"}** is starting a **Dicey party**! Everyone plays their own scorecard at their own pace, and the highest score wins.`,
        `Players (${players.length}/${MAX_PLAYERS}): ${players.map((p) => `<@${p.user_id}>`).join(", ")}`,
        `-# Press Join to play. The host presses Start when everyone's in.`,
      ].join("\n"),
      components: [row(button(`join:${game.id}`, "Join", 3), button(`leave:${game.id}`, "Leave", 2), button(`start:${game.id}`, "Start", 1), openBoardButton())],
    };
  }
  return {
    content: [
      game.status === "active" ? `🎲 **Dicey party** is on!` : `🎲 **Dicey party** is over.`,
      `Players: ${players.map((p) => `<@${p.user_id}>`).join(", ")}`,
      game.status === "active" ? `-# Press **My card** to play (or use the board). Take your time: everyone plays at their own pace.` : "",
    ].filter(Boolean).join("\n"),
    components: game.status === "active" ? [row(button(`card:${game.id}`, "My card", 1, { emoji: "🎲" }), button(`scores:${game.id}`, "Scores", 2), openBoardButton())] : [],
  };
}

export async function scoresText(store: Store, game: Game): Promise<string> {
  const players = await store.players(game.id);
  const rows = standings(players.filter((p) => p.status !== "quit"));
  const head = game.mode === "solo" ? `🎲 **${players[0]?.name}**'s Dicey game` : game.status === "finished" ? "🎲 **Dicey party: final scores**" : "🎲 **Dicey party scores**";
  const lines = rows.map(({ player: p, total, place }) => {
    const state = p.status === "done" ? "done" : `${boxesFilled(p.card)}/${TURNS} boxes`;
    return `${place}. **${p.name}**: ${total} (${state})`;
  });
  const quitters = players.filter((p) => p.status === "quit").map((p) => p.name);
  if (quitters.length) lines.push(`-# Left: ${quitters.join(", ")}`);
  return [head, ...lines].join("\n");
}

// ---------- Slash commands ----------

export async function handleCommand(ctx: Ctx): Promise<Reply> {
  const i = ctx.interaction;
  const name = i.data?.name;
  const { sub, values } = readOptions(i.data?.options);
  if (!i.guild_id) return private_("Dicey works in servers only.");
  const channel = getChannelId(i);
  const me = who(i);

  if (name === "stats") return stats(ctx, values.player ? { id: values.player, name: resolvedName(i, values.player) } : me);
  if (name === "leaderboard") return leaderboard(ctx, (values.by as LeaderBy) || "best");
  if (name !== "dicey") return private_("Unknown command.");

  switch (sub) {
    case "solo": {
      const o = await startSolo(ctx, i.guild_id, channel, me);
      if (!o.ok) return private_(o.message);
      return panelReply(ctx, o.game!, o.player!, o.message);
    }
    case "party": {
      const o = await openParty(ctx, i.guild_id, channel, me);
      if (!o.ok) return private_(o.message);
      const m = await lobbyMessage(ctx.store, o.game!);
      return reply(m.content, { components: m.components });
    }
    case "card": {
      const cur = await ctx.store.latest(channel, me.id);
      if (!cur) return private_("You don't have a game in this channel. Start one with `/dicey solo` or `/dicey party`.");
      if (cur.game.status === "lobby") return private_("Your party hasn't started yet. The host presses **Start**.");
      return panelReply(ctx, cur.game, cur.player);
    }
    case "scores": {
      const cur = await ctx.store.latest(channel, me.id);
      if (!cur) return private_("You don't have a game in this channel.");
      return reply(await scoresText(ctx.store, cur.game));
    }
    case "quit": {
      const cur = await ctx.store.current(channel, me.id);
      if (!cur) return private_("You don't have a game going in this channel.");
      const o = await quit(ctx, cur.game.id, me.id);
      announce(ctx, o);
      return private_(o.message);
    }
    case "open":
      return { type: ResponseType.LAUNCH_ACTIVITY };
    case "help":
    default:
      return private_(HELP);
  }
}

// ---------- Buttons and menus ----------

export async function handleComponent(ctx: Ctx): Promise<Reply> {
  const i = ctx.interaction;
  const [action, gameId, arg] = (i.data?.custom_id ?? "").split(":");
  const me = who(i);
  if (action === "open") return { type: ResponseType.LAUNCH_ACTIVITY };

  // Playing: these buttons sit on your private card, so we update it in place.
  if (action === "roll" || action === "hold" || action === "score") {
    const o =
      action === "roll" ? await roll(ctx, gameId, me.id)
      : action === "hold" ? await hold(ctx, gameId, me.id, Number(arg))
      : await score(ctx, gameId, me.id, i.data?.values?.[0] ?? "");
    announce(ctx, o);
    const game = o.game ?? (await ctx.store.getGame(gameId));
    const player = o.player ?? (await ctx.store.player(gameId, me.id));
    if (!game || !player) return private_(o.message);
    return panelUpdate(ctx, game, player, o.ok ? o.message : `⚠️ ${o.message}`);
  }

  if (action === "card") {
    const [game, player] = await Promise.all([ctx.store.getGame(gameId), ctx.store.player(gameId, me.id)]);
    if (!game || !player) return private_("You're not in this game. Start your own with `/dicey solo` or `/dicey party`.");
    return panelReply(ctx, game, player);
  }

  if (action === "scores") {
    const game = await ctx.store.getGame(gameId);
    if (!game) return private_("That game is gone.");
    return private_(await scoresText(ctx.store, game));
  }

  // Lobby buttons update the lobby message for everyone.
  if (action === "join" || action === "leave" || action === "start") {
    const o = action === "join" ? await joinParty(ctx, gameId, me) : action === "leave" ? await leaveParty(ctx, gameId, me) : await startParty(ctx, gameId, me);
    if (!o.ok) return private_(o.message);
    const game = (await ctx.store.getGame(gameId))!;
    const m = await lobbyMessage(ctx.store, game);
    if (action === "start") {
      const players = await ctx.store.players(gameId);
      ctx.later(() => followUp(i, `🎲 The Dicey party is starting! ${players.map((p) => `<@${p.user_id}>`).join(" ")}, press **My card** above to play.`, { ping: players.map((p) => p.user_id) }));
    }
    return updateMessage(m.content, { components: m.components });
  }

  return private_("That button is from an older version of Dicey. Try the command again.");
}

// ---------- Stats ----------

async function stats(ctx: Ctx, user: { id: string; name: string }): Promise<Reply> {
  const s = await ctx.store.stats(ctx.interaction.guild_id!, user.id);
  if (!s.games) return reply(`**${user.name}** hasn't finished a game of Dicey here yet.`);
  const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "–");
  return reply(
    [
      `📊 **${user.name}**'s Dicey stats`,
      `Games: **${s.games}** (${s.soloGames} solo, ${s.partyGames} party)`,
      `High score: **${s.best}** · Average: **${s.average.toFixed(1)}**`,
      `Party wins: **${s.wins}** of ${s.partyGames} (${pct(s.wins, s.partyGames)})`,
      `Dicey rolls: **${s.diceys}** · Upper bonus: **${s.upperBonuses}** of ${s.games} games (${pct(s.upperBonuses, s.games)})`,
    ].join("\n"),
  );
}

async function leaderboard(ctx: Ctx, by: LeaderBy): Promise<Reply> {
  const rows = await ctx.store.leaderboard(ctx.interaction.guild_id!, by);
  const title = { best: "High scores", average: "Best average score", wins: "Most party wins" }[by];
  if (!rows.length) {
    const why = by === "average" ? ` (you need ${MIN_GAMES_FOR_AVERAGE} finished games to show up)` : by === "wins" ? " (nobody has won a party yet)" : "";
    return reply(`🏆 **Dicey leaderboard: ${title}**\nNobody here yet${why}.`);
  }
  const lines = rows.map((r, n) => {
    const main = by === "best" ? `**${r.best}**` : by === "average" ? `**${r.average.toFixed(1)}**` : `**${r.wins}** win${r.wins === 1 ? "" : "s"}`;
    const extra = by === "wins" ? `${r.partyGames} party games` : `${r.games} games`;
    return `${["🥇", "🥈", "🥉"][n] ?? `${n + 1}.`} ${r.name}: ${main} (${extra})`;
  });
  return reply(`🏆 **Dicey leaderboard: ${title}**\n${lines.join("\n")}`);
}

export const HELP = [
  "**🎲 How to play Dicey**",
  "Each turn, roll five dice up to three times. Between rolls, tap dice to **hold** them. Then score the roll in one of 13 boxes. Every box gets used once, so after 13 turns your card is full.",
  "",
  "**Upper boxes** (Ones to Sixes): the total of that number. Get 63 or more across them for a **+35 bonus**.",
  "**Three / Four of a Kind**: total of all dice. **Full House** (3 + 2): 25. **Small Straight** (4 in a row): 30. **Large Straight** (5 in a row): 40. **Chance**: total of all dice.",
  "**Dicey** (five of a kind): 50. Every extra Dicey after that is a **+100 bonus**, and also counts as a wild card: it goes in the matching upper box if that's open, otherwise any lower box at full points.",
  "Rolls that don't fit a box score 0 there, so sometimes you'll have to take a zero.",
  "",
  "**Commands**",
  "• `/dicey solo`: play on your own for a high score",
  "• `/dicey party`: start a game for 2 to 6 players. Everyone plays their own card at their own pace; highest total wins",
  "• `/dicey card`: show your card again · `/dicey scores`: everyone's scores · `/dicey quit`: drop your game",
  "• `/dicey open`: open the pop-up board",
  "• `/stats` and `/leaderboard`: how everyone's doing",
].join("\n");
