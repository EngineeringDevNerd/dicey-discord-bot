// Database reads and writes (Cloudflare D1, which is SQLite).

import { emptyCard, type Card } from "./rules";

export type Mode = "solo" | "party";
export type GameStatus = "lobby" | "active" | "finished" | "cancelled";
export type PlayerStatus = "playing" | "done" | "quit";

export interface Game {
  id: string;
  guild_id: string;
  channel_id: string;
  host_id: string;
  mode: Mode;
  status: GameStatus;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  updated_at: number;
}

interface PlayerRow {
  game_id: string;
  user_id: string;
  name: string;
  seat: number;
  dice: string;
  held: string;
  rolls: number;
  card: string;
  dicey_bonus: number;
  status: PlayerStatus;
  finished_at: number | null;
  version: number;
}

/** A player with their dice and card unpacked. */
export interface Player {
  game_id: string;
  user_id: string;
  name: string;
  seat: number;
  dice: number[];
  held: boolean[];
  rolls: number;
  card: Card;
  dicey_bonus: number;
  status: PlayerStatus;
  finished_at: number | null;
  version: number;
}

export interface Result {
  game_id: string;
  user_id: string;
  guild_id: string;
  name: string;
  mode: Mode;
  score: number;
  place: number | null;
  players: number;
  diceys: number;
  upper_bonus: number;
  ended_at: number;
}

export interface Stats {
  games: number;
  best: number;
  average: number;
  soloGames: number;
  partyGames: number;
  wins: number;
  diceys: number;
  upperBonuses: number;
}

export interface LeaderRow {
  user_id: string;
  name: string;
  games: number;
  best: number;
  average: number;
  wins: number;
  partyGames: number;
}

export type LeaderBy = "best" | "average" | "wins";
/** Fewest games to show up on the average leaderboard, so one lucky game doesn't top it. */
export const MIN_GAMES_FOR_AVERAGE = 5;

export const MAX_PLAYERS = 6;

function unpack(r: PlayerRow): Player {
  const parsed = JSON.parse(r.card) as Partial<Card>;
  return {
    ...r,
    dice: [...r.dice].map(Number),
    held: [...r.held].map((c) => c === "1"),
    card: { ...emptyCard(), ...parsed },
  };
}

const packDice = (d: number[]) => d.join("");
const packHeld = (h: boolean[]) => h.map((x) => (x ? "1" : "0")).join("");

export function newPlayer(gameId: string, userId: string, name: string, seat: number): Player {
  return {
    game_id: gameId, user_id: userId, name, seat, dice: [0, 0, 0, 0, 0], held: [false, false, false, false, false],
    rolls: 0, card: emptyCard(), dicey_bonus: 0, status: "playing", finished_at: null, version: 0,
  };
}

export class Store {
  constructor(private db: D1Database) {}

  private insertPlayer(p: Player) {
    return this.db
      .prepare("INSERT INTO players (game_id, user_id, name, seat, dice, held, rolls, card, dicey_bonus, status, finished_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(p.game_id, p.user_id, p.name, p.seat, packDice(p.dice), packHeld(p.held), p.rolls, JSON.stringify(p.card), p.dicey_bonus, p.status, p.finished_at, p.version);
  }

  async createGame(g: Game, host: Player): Promise<void> {
    await this.db.batch([
      this.db
        .prepare("INSERT INTO games (id, guild_id, channel_id, host_id, mode, status, created_at, started_at, ended_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(g.id, g.guild_id, g.channel_id, g.host_id, g.mode, g.status, g.created_at, g.started_at, g.ended_at, g.updated_at),
      this.insertPlayer(host),
    ]);
  }

  getGame(id: string): Promise<Game | null> {
    return this.db.prepare("SELECT * FROM games WHERE id = ?").bind(id).first<Game>();
  }

  async players(gameId: string): Promise<Player[]> {
    const { results } = await this.db.prepare("SELECT * FROM players WHERE game_id = ? ORDER BY seat").bind(gameId).all<PlayerRow>();
    return results.map(unpack);
  }

  async player(gameId: string, userId: string): Promise<Player | null> {
    const r = await this.db.prepare("SELECT * FROM players WHERE game_id = ? AND user_id = ?").bind(gameId, userId).first<PlayerRow>();
    return r ? unpack(r) : null;
  }

  /** The game you're still playing (or waiting to start) in this channel. */
  async current(channelId: string, userId: string): Promise<{ game: Game; player: Player } | null> {
    const r = await this.db
      .prepare(
        `SELECT g.id AS gid FROM players p JOIN games g ON g.id = p.game_id
         WHERE g.channel_id = ? AND p.user_id = ? AND p.status = 'playing' AND g.status IN ('lobby', 'active')
         ORDER BY g.created_at DESC LIMIT 1`,
      )
      .bind(channelId, userId)
      .first<{ gid: string }>();
    if (!r) return null;
    const [game, player] = await Promise.all([this.getGame(r.gid), this.player(r.gid, userId)]);
    return game && player ? { game, player } : null;
  }

  /** Your latest game in this channel, including one that's over. */
  async latest(channelId: string, userId: string): Promise<{ game: Game; player: Player } | null> {
    const r = await this.db
      .prepare(
        `SELECT g.id AS gid FROM players p JOIN games g ON g.id = p.game_id
         WHERE g.channel_id = ? AND p.user_id = ? AND g.status != 'cancelled'
         ORDER BY (p.status = 'playing' AND g.status IN ('lobby', 'active')) DESC, g.created_at DESC LIMIT 1`,
      )
      .bind(channelId, userId)
      .first<{ gid: string }>();
    if (!r) return null;
    const [game, player] = await Promise.all([this.getGame(r.gid), this.player(r.gid, userId)]);
    return game && player ? { game, player } : null;
  }

  /** Party lobbies waiting for players in this channel. */
  async lobbies(channelId: string): Promise<Game[]> {
    const { results } = await this.db.prepare("SELECT * FROM games WHERE channel_id = ? AND status = 'lobby' ORDER BY created_at").bind(channelId).all<Game>();
    return results;
  }

  /** Add a player to a lobby. False if the lobby filled up or closed first. */
  async join(game: Game, p: Player, now: number): Promise<boolean> {
    const res = await this.db
      .prepare(
        `INSERT INTO players (game_id, user_id, name, seat, dice, held, rolls, card, dicey_bonus, status, finished_at, version)
         SELECT ?, ?, ?, (SELECT COALESCE(MAX(seat), -1) + 1 FROM players WHERE game_id = ?), '00000', '00000', 0, ?, 0, 'playing', NULL, 0
         WHERE (SELECT status FROM games WHERE id = ?) = 'lobby'
           AND (SELECT COUNT(*) FROM players WHERE game_id = ?) < ?
           AND NOT EXISTS (SELECT 1 FROM players WHERE game_id = ? AND user_id = ?)`,
      )
      .bind(game.id, p.user_id, p.name, game.id, JSON.stringify(p.card), game.id, game.id, MAX_PLAYERS, game.id, p.user_id)
      .run();
    if (res.meta.changes) await this.touch(game.id, now);
    return res.meta.changes > 0;
  }

  async leave(gameId: string, userId: string, now: number): Promise<void> {
    await this.db.prepare("DELETE FROM players WHERE game_id = ? AND user_id = ?").bind(gameId, userId).run();
    await this.touch(gameId, now);
  }

  async touch(gameId: string, now: number): Promise<void> {
    await this.db.prepare("UPDATE games SET updated_at = ? WHERE id = ?").bind(now, gameId).run();
  }

  /** Lobby -> active. False if someone else started or cancelled it first. */
  async start(gameId: string, now: number): Promise<boolean> {
    const res = await this.db.prepare("UPDATE games SET status = 'active', started_at = ?, updated_at = ? WHERE id = ? AND status = 'lobby'").bind(now, now, gameId).run();
    return res.meta.changes > 0;
  }

  /** Save a player's dice and card. False if it changed since we read it (a double press): nothing is saved. */
  async savePlayer(p: Player, now: number): Promise<boolean> {
    const res = await this.db
      .prepare(
        `UPDATE players SET dice = ?, held = ?, rolls = ?, card = ?, dicey_bonus = ?, status = ?, finished_at = ?, version = version + 1
         WHERE game_id = ? AND user_id = ? AND version = ?`,
      )
      .bind(packDice(p.dice), packHeld(p.held), p.rolls, JSON.stringify(p.card), p.dicey_bonus, p.status, p.finished_at, p.game_id, p.user_id, p.version)
      .run();
    if (!res.meta.changes) return false;
    p.version++;
    await this.touch(p.game_id, now);
    return true;
  }

  async cancel(gameId: string, now: number): Promise<boolean> {
    const res = await this.db
      .prepare("UPDATE games SET status = 'cancelled', ended_at = ?, updated_at = ? WHERE id = ? AND status IN ('lobby', 'active')")
      .bind(now, now, gameId)
      .run();
    return res.meta.changes > 0;
  }

  /** End a game and record everyone's result. False if it had already ended. */
  async finish(gameId: string, results: Result[], now: number): Promise<boolean> {
    const end = await this.db
      .prepare("UPDATE games SET status = 'finished', ended_at = ?, updated_at = ? WHERE id = ? AND status = 'active'")
      .bind(now, now, gameId)
      .run();
    if (!end.meta.changes) return false;
    if (results.length)
      await this.db.batch(
        results.map((r) =>
          this.db
            .prepare("INSERT OR IGNORE INTO results (game_id, user_id, guild_id, name, mode, score, place, players, diceys, upper_bonus, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(r.game_id, r.user_id, r.guild_id, r.name, r.mode, r.score, r.place, r.players, r.diceys, r.upper_bonus, r.ended_at),
        ),
      );
    return true;
  }

  /** Games in this channel still going, plus ones that ended since `since`. */
  async channelGames(channelId: string, since: number): Promise<Game[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM games WHERE channel_id = ? AND (status IN ('lobby', 'active') OR (status = 'finished' AND ended_at >= ?)) ORDER BY created_at DESC LIMIT 20")
      .bind(channelId, since)
      .all<Game>();
    return results;
  }

  /** Lobbies and games nobody has touched since `before`. */
  async stale(lobbyBefore: number, gameBefore: number): Promise<Game[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM games WHERE (status = 'lobby' AND updated_at < ?) OR (status = 'active' AND updated_at < ?) LIMIT 50")
      .bind(lobbyBefore, gameBefore)
      .all<Game>();
    return results;
  }

  async best(guildId: string, userId: string): Promise<number | null> {
    const r = await this.db.prepare("SELECT MAX(score) AS best FROM results WHERE guild_id = ? AND user_id = ?").bind(guildId, userId).first<{ best: number | null }>();
    return r?.best ?? null;
  }

  async stats(guildId: string, userId: string): Promise<Stats> {
    const r = await this.db
      .prepare(
        `SELECT COUNT(*) AS games, COALESCE(MAX(score), 0) AS best, COALESCE(AVG(score), 0) AS average,
           SUM(mode = 'solo') AS soloGames, SUM(mode = 'party') AS partyGames, SUM(mode = 'party' AND place = 1) AS wins,
           COALESCE(SUM(diceys), 0) AS diceys, COALESCE(SUM(upper_bonus), 0) AS upperBonuses
         FROM results WHERE guild_id = ? AND user_id = ?`,
      )
      .bind(guildId, userId)
      .first<Stats>();
    return {
      games: r?.games ?? 0, best: r?.best ?? 0, average: r?.average ?? 0, soloGames: r?.soloGames ?? 0,
      partyGames: r?.partyGames ?? 0, wins: r?.wins ?? 0, diceys: r?.diceys ?? 0, upperBonuses: r?.upperBonuses ?? 0,
    };
  }

  async leaderboard(guildId: string, by: LeaderBy, limit = 10): Promise<LeaderRow[]> {
    const order = { best: "best DESC, average DESC", average: "average DESC, games DESC", wins: "wins DESC, partyGames ASC" }[by];
    const having = { best: "", average: `HAVING games >= ${MIN_GAMES_FOR_AVERAGE}`, wins: "HAVING wins > 0" }[by];
    const { results } = await this.db
      .prepare(
        `SELECT user_id, (SELECT name FROM results r2 WHERE r2.guild_id = results.guild_id AND r2.user_id = results.user_id ORDER BY ended_at DESC LIMIT 1) AS name,
           COUNT(*) AS games, MAX(score) AS best, AVG(score) AS average,
           SUM(mode = 'party' AND place = 1) AS wins, SUM(mode = 'party') AS partyGames
         FROM results WHERE guild_id = ? GROUP BY user_id ${having} ORDER BY ${order} LIMIT ?`,
      )
      .bind(guildId, limit)
      .all<LeaderRow>();
    return results;
  }
}
