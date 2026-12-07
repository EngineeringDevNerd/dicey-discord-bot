// Everything you can do in a game. Slash commands, buttons and the board app
// all call these, so the rules can't drift apart. Each returns what to tell
// the player privately, plus anything worth announcing in the channel.

import { MAX_PLAYERS, newPlayer, type Game, type Player, type Result, type Store } from "./db";
import {
  DICEY, ROLLS_PER_TURN, allowedCategories, cardDone, categoryName, earnsDiceyBonus, isCategory, isDicey,
  pointsFor, rollDice, totals,
} from "./rules";

export interface GameCtx {
  store: Store;
  now: number;
  /** 0 <= x < 1. Secure random in production; fixed in tests. */
  rand: () => number;
}

export interface Who {
  id: string;
  name: string;
}

export interface Outcome {
  ok: boolean;
  /** Shown only to the player. */
  message: string;
  /** Posted in the channel for everyone. */
  announce: string[];
  game?: Game;
  player?: Player;
}

/** Lobbies close after a day; games nobody touches for a week end. */
export const LOBBY_TTL_MS = 24 * 3600_000;
export const IDLE_GAME_MS = 7 * 24 * 3600_000;

const fail = (message: string): Outcome => ({ ok: false, message, announce: [] });
const ok = (message: string, game: Game, player?: Player, announce: string[] = []): Outcome => ({ ok: true, message, announce, game, player });

const newId = () => {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(36).padStart(2, "0").slice(-2)).join("");
};

const ALREADY = "You already have a game going in this channel. Use `/dicey card` to keep playing, or `/dicey quit` to drop it.";

async function newGame(ctx: GameCtx, guildId: string, channelId: string, who: Who, mode: Game["mode"]): Promise<Outcome> {
  if (await ctx.store.current(channelId, who.id)) return fail(ALREADY);
  const game: Game = {
    id: newId(), guild_id: guildId, channel_id: channelId, host_id: who.id, mode,
    status: mode === "solo" ? "active" : "lobby", created_at: ctx.now, started_at: mode === "solo" ? ctx.now : null, ended_at: null, updated_at: ctx.now,
  };
  const player = newPlayer(game.id, who.id, who.name, 0);
  await ctx.store.createGame(game, player);
  return ok(mode === "solo" ? "New game! Roll the dice to start your first turn." : "Party lobby opened.", game, player);
}

export const startSolo = (ctx: GameCtx, guildId: string, channelId: string, who: Who) => newGame(ctx, guildId, channelId, who, "solo");
export const openParty = (ctx: GameCtx, guildId: string, channelId: string, who: Who) => newGame(ctx, guildId, channelId, who, "party");

export async function joinParty(ctx: GameCtx, gameId: string, who: Who): Promise<Outcome> {
  const game = await ctx.store.getGame(gameId);
  if (!game || game.status !== "lobby") return fail("This party has already started or closed.");
  if (await ctx.store.player(gameId, who.id)) return fail("You're already in this party.");
  const mine = await ctx.store.current(game.channel_id, who.id);
  if (mine) return fail(ALREADY);
  if (!(await ctx.store.join(game, newPlayer(game.id, who.id, who.name, 0), ctx.now))) return fail(`This party is full (${MAX_PLAYERS} players) or has already started.`);
  return ok("You're in! The host starts the game when everyone's here.", game);
}

export async function leaveParty(ctx: GameCtx, gameId: string, who: Who): Promise<Outcome> {
  const game = await ctx.store.getGame(gameId);
  if (!game || game.status !== "lobby") return fail("This party has already started or closed.");
  if (!(await ctx.store.player(gameId, who.id))) return fail("You're not in this party.");
  if (game.host_id === who.id) {
    await ctx.store.cancel(gameId, ctx.now);
    return ok("You closed the party.", { ...game, status: "cancelled" });
  }
  await ctx.store.leave(gameId, who.id, ctx.now);
  return ok("You left the party.", game);
}

export async function startParty(ctx: GameCtx, gameId: string, who: Who): Promise<Outcome> {
  const game = await ctx.store.getGame(gameId);
  if (!game || game.status !== "lobby") return fail("This party has already started or closed.");
  if (game.host_id !== who.id) return fail("Only the host can start the game.");
  const players = await ctx.store.players(gameId);
  if (players.length < 2) return fail("You need at least one more player. Wait for someone to join, or play `/dicey solo`.");
  if (!(await ctx.store.start(gameId, ctx.now))) return fail("This party has already started or closed.");
  return ok("Game on!", { ...game, status: "active", started_at: ctx.now });
}

/** Load your game and check you can still play it. */
async function mine(ctx: GameCtx, gameId: string, userId: string): Promise<{ game: Game; player: Player } | Outcome> {
  const [game, player] = await Promise.all([ctx.store.getGame(gameId), ctx.store.player(gameId, userId)]);
  if (!game || !player) return fail("That game isn't yours.");
  if (game.status === "lobby") return fail("The game hasn't started yet. The host presses Start.");
  if (game.status !== "active") return fail("That game is over. Start a new one with `/dicey solo` or `/dicey party`.");
  if (player.status === "done") return fail("Your card is full. Waiting on the others to finish.");
  if (player.status === "quit") return fail("You left that game.");
  return { game, player };
}

const isOutcome = (x: unknown): x is Outcome => typeof (x as Outcome).ok === "boolean";
const TOO_FAST = "Whoa, too fast. Try that again.";

export async function roll(ctx: GameCtx, gameId: string, userId: string): Promise<Outcome> {
  const m = await mine(ctx, gameId, userId);
  if (isOutcome(m)) return m;
  const { game, player } = m;
  if (player.rolls >= ROLLS_PER_TURN) return fail("That was your last roll. Pick a box to score it in.");
  // Holds only carry over within a turn.
  const held = player.rolls === 0 ? [false, false, false, false, false] : player.held;
  if (held.every(Boolean)) return fail("You're holding all five dice. Let go of some to roll them, or pick a box to score.");
  player.dice = rollDice(player.dice, held, ctx.rand);
  player.held = held;
  player.rolls++;
  if (!(await ctx.store.savePlayer(player, ctx.now))) return fail(TOO_FAST);
  const left = ROLLS_PER_TURN - player.rolls;
  const dicey = isDicey(player.dice) ? "🎲 **Five of a kind!** " : "";
  return ok(`${dicey}${left ? `${left} roll${left === 1 ? "" : "s"} left.` : "Last roll. Pick a box to score."}`, game, player);
}

/** Hold or let go of dice. Pass one index to flip it, or all five flags. */
export async function hold(ctx: GameCtx, gameId: string, userId: string, change: number | boolean[]): Promise<Outcome> {
  const m = await mine(ctx, gameId, userId);
  if (isOutcome(m)) return m;
  const { game, player } = m;
  if (player.rolls === 0) return fail("Roll first, then pick dice to hold.");
  if (player.rolls >= ROLLS_PER_TURN) return fail("No rolls left, so holding won't change anything. Pick a box to score.");
  if (typeof change === "number") {
    if (!(change >= 0 && change < 5)) return fail("There's no die there.");
    player.held = player.held.map((h, i) => (i === change ? !h : h));
  } else {
    if (!Array.isArray(change) || change.length !== 5) return fail("There's no die there.");
    player.held = change.map(Boolean);
  }
  if (!(await ctx.store.savePlayer(player, ctx.now))) return fail(TOO_FAST);
  return ok("", game, player);
}

export async function score(ctx: GameCtx, gameId: string, userId: string, key: string): Promise<Outcome> {
  const m = await mine(ctx, gameId, userId);
  if (isOutcome(m)) return m;
  const { game, player } = m;
  if (!isCategory(key)) return fail("There's no box by that name.");
  if (player.rolls === 0) return fail("Roll the dice first.");
  if (player.card[key] !== null) return fail(`You've already filled **${categoryName(key)}**.`);
  const allowed = allowedCategories(player.card, player.dice);
  if (!allowed.includes(key)) {
    return fail(`Five of a kind with Dicey already filled: you have to use **${allowed.map(categoryName).join("**, **")}**.`);
  }
  const points = pointsFor(player.card, key, player.dice);
  const bonus = earnsDiceyBonus(player.card, player.dice);
  const dice = player.dice;
  player.card[key] = points;
  if (bonus) player.dicey_bonus++;
  player.dice = [0, 0, 0, 0, 0];
  player.held = [false, false, false, false, false];
  player.rolls = 0;
  const done = cardDone(player.card);
  if (done) {
    player.status = "done";
    player.finished_at = ctx.now;
  }
  if (!(await ctx.store.savePlayer(player, ctx.now))) return fail(TOO_FAST);

  const announce: string[] = [];
  const name = `**${player.name}**`;
  if (key === "dicey" && points === DICEY) announce.push(`🎲 ${name} rolled a **Dicey**! Five ${dice[0]}s for 50 points.`);
  else if (bonus) announce.push(`🎲🎲 ${name} rolled another **Dicey**! +100 bonus.`);
  let message = `${categoryName(key)}: **${points}** point${points === 1 ? "" : "s"}${bonus ? " + **100** Dicey bonus" : ""}.`;
  if (done) {
    const total = totals(player.card, player.dicey_bonus).total;
    message += ` Card full! Final score **${total}**.`;
    announce.push(...(await afterPlayerDone(ctx, game, player)));
  } else {
    message += " Roll for your next turn.";
  }
  const after = (await ctx.store.getGame(game.id)) ?? game;
  return ok(message, after, player, announce);
}

/** Drop out of your game. A solo game is called off and doesn't count. */
export async function quit(ctx: GameCtx, gameId: string, userId: string): Promise<Outcome> {
  const game = await ctx.store.getGame(gameId);
  const player = game && (await ctx.store.player(gameId, userId));
  if (!game || !player) return fail("That game isn't yours.");
  if (game.status === "lobby") return leaveParty(ctx, gameId, { id: userId, name: player.name });
  if (game.status !== "active" || player.status !== "playing") return fail("You're not playing that game anymore.");
  if (game.mode === "solo") {
    await ctx.store.cancel(gameId, ctx.now);
    return ok("Game dropped. It won't count in your stats.", { ...game, status: "cancelled" }, player);
  }
  player.status = "quit";
  player.finished_at = ctx.now;
  if (!(await ctx.store.savePlayer(player, ctx.now))) return fail(TOO_FAST);
  const announce = [`**${player.name}** left the Dicey party.`];
  const players = await ctx.store.players(gameId);
  if (players.every((p) => p.status !== "playing")) announce.push(...(await endGame(ctx, game, players)));
  return ok("You left the game. It won't count in your stats.", game, player, announce);
}

async function afterPlayerDone(ctx: GameCtx, game: Game, player: Player): Promise<string[]> {
  const total = totals(player.card, player.dicey_bonus).total;
  if (game.mode === "solo") {
    const best = await ctx.store.best(game.guild_id, player.user_id);
    const out = await endGame(ctx, game, [player]);
    const pb = best !== null && total > best ? " That's a new personal best!" : "";
    return [`🎲 **${player.name}** finished a game of Dicey with **${total}** points!${pb}`, ...out];
  }
  const players = await ctx.store.players(game.id);
  const waiting = players.filter((p) => p.status === "playing");
  if (waiting.length) return [`✅ **${player.name}** filled their card with **${total}** points. Still playing: ${waiting.map((p) => p.name).join(", ")}.`];
  return endGame(ctx, game, players);
}

const MEDALS = ["🥇", "🥈", "🥉"];

/** Places by score; ties share a place. */
export function standings(players: Player[]): Array<{ player: Player; total: number; place: number }> {
  const rows = players.map((p) => ({ player: p, total: totals(p.card, p.dicey_bonus).total, place: 0 })).sort((a, b) => b.total - a.total);
  rows.forEach((r, i) => (r.place = i > 0 && rows[i - 1].total === r.total ? rows[i - 1].place : i + 1));
  return rows;
}

/** Finish the game: record results for everyone who filled their card. */
async function endGame(ctx: GameCtx, game: Game, players: Player[]): Promise<string[]> {
  const finishers = players.filter((p) => p.status === "done");
  if (!finishers.length) {
    await ctx.store.cancel(game.id, ctx.now);
    return game.mode === "party" ? ["The Dicey party ended with nobody finishing."] : [];
  }
  const table = standings(finishers);
  const results: Result[] = table.map(({ player: p, total, place }) => ({
    game_id: game.id, user_id: p.user_id, guild_id: game.guild_id, name: p.name, mode: game.mode, score: total,
    place: game.mode === "party" ? place : null, players: finishers.length,
    diceys: (p.card.dicey === DICEY ? 1 : 0) + p.dicey_bonus, upper_bonus: totals(p.card, p.dicey_bonus).upperBonus ? 1 : 0, ended_at: ctx.now,
  }));
  if (!(await ctx.store.finish(game.id, results, ctx.now))) return [];
  if (game.mode === "solo") return [];
  const lines = table.map(({ player: p, total, place }) => `${MEDALS[place - 1] ?? `${place}.`} **${p.name}**: ${total}`);
  const winners = table.filter((r) => r.place === 1).map((r) => r.player);
  const head = winners.length > 1 ? `🏆 It's a tie! ${winners.map((w) => `<@${w.user_id}>`).join(" and ")} win the Dicey party!` : `🏆 <@${winners[0].user_id}> wins the Dicey party!`;
  return [`${head}\n${lines.join("\n")}`];
}

/** End lobbies nobody started within a day, and games nobody touched for a week. */
export async function sweep(ctx: GameCtx): Promise<Array<{ channelId: string; text: string }>> {
  const stale = await ctx.store.stale(ctx.now - LOBBY_TTL_MS, ctx.now - IDLE_GAME_MS);
  const notes: Array<{ channelId: string; text: string }> = [];
  for (const g of stale) {
    if (g.status === "lobby" || g.mode === "solo") {
      await ctx.store.cancel(g.id, ctx.now);
      continue;
    }
    const players = await ctx.store.players(g.id);
    for (const p of players.filter((x) => x.status === "playing")) {
      p.status = "quit";
      p.finished_at = ctx.now;
      await ctx.store.savePlayer(p, ctx.now);
    }
    for (const text of await endGame(ctx, g, players)) notes.push({ channelId: g.channel_id, text: `⏰ Nobody rolled for a week, so this game ended.\n${text}` });
  }
  return notes;
}
