import { describe, expect, it } from "vitest";
import { hold, joinParty, openParty, quit, roll, score, startParty, startSolo, sweep, IDLE_GAME_MS, type GameCtx } from "../src/game";
import { CATEGORY_KEYS } from "../src/rules";
import { loadedDice, world } from "./helpers";

const me = { id: "1", name: "Dallas" };
const you = { id: "2", name: "Sylvia" };

function gctx(w: ReturnType<typeof world>): GameCtx {
  return { store: w.store, now: w.now, rand: w.rand };
}

/** Roll once and score each box in order until the card is full. */
async function playOut(ctx: GameCtx, gameId: string, userId: string) {
  let last;
  for (const k of CATEGORY_KEYS) {
    expect((await roll(ctx, gameId, userId)).ok).toBe(true);
    last = await score(ctx, gameId, userId, k);
    expect(last.ok).toBe(true);
  }
  return last!;
}

describe("solo game", () => {
  it("rolls, holds and scores", async () => {
    const w = world();
    const ctx = gctx(w);
    const g = (await startSolo(ctx, "guild", "chan", me)).game!;
    expect((await hold(ctx, g.id, me.id, 0)).message).toMatch(/Roll first/);
    const r1 = await roll(ctx, g.id, me.id);
    expect(r1.player!.dice).toEqual([1, 2, 3, 4, 5]);
    expect(r1.message).toMatch(/2 rolls left/);
    await hold(ctx, g.id, me.id, 4);
    const r2 = await roll(ctx, g.id, me.id);
    expect(r2.player!.dice).toEqual([6, 1, 2, 3, 5]);
    await roll(ctx, g.id, me.id);
    expect((await roll(ctx, g.id, me.id)).message).toMatch(/last roll/);
    expect((await hold(ctx, g.id, me.id, 1)).message).toMatch(/No rolls left/);
    const s = await score(ctx, g.id, me.id, "chance");
    expect(s.ok).toBe(true);
    expect(s.player!.card.chance).toBeGreaterThan(0);
    expect(s.player!.rolls).toBe(0);
    expect((await score(ctx, g.id, me.id, "ones")).message).toMatch(/Roll the dice first/);
    await roll(ctx, g.id, me.id);
    expect((await score(ctx, g.id, me.id, "chance")).message).toMatch(/already filled/);
  });

  it("allows one game per channel", async () => {
    const w = world();
    const ctx = gctx(w);
    await startSolo(ctx, "guild", "chan", me);
    expect((await startSolo(ctx, "guild", "chan", me)).ok).toBe(false);
    expect((await startSolo(ctx, "guild", "other", me)).ok).toBe(true);
  });

  it("ignores a double press", async () => {
    const w = world();
    const ctx = gctx(w);
    const g = (await startSolo(ctx, "guild", "chan", me)).game!;
    const [a, b] = await Promise.all([roll(ctx, g.id, me.id), roll(ctx, g.id, me.id)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect((await w.store.player(g.id, me.id))!.rolls).toBe(1);
  });

  it("finishes after 13 turns and records the result", async () => {
    const w = world();
    const ctx = gctx(w);
    const g = (await startSolo(ctx, "guild", "chan", me)).game!;
    const last = await playOut(ctx, g.id, me.id);
    expect(last.message).toMatch(/Card full/);
    expect(last.announce.join()).toMatch(/finished a game of Dicey with \*\*\d+\*\* points/);
    expect((await w.store.getGame(g.id))!.status).toBe("finished");
    const s = await w.store.stats("guild", me.id);
    expect(s.games).toBe(1);
    expect(s.soloGames).toBe(1);
    expect((await roll(ctx, g.id, me.id)).message).toMatch(/is over|card is full/);
  });

  it("announces a Dicey and the +100 bonus", async () => {
    const w = world();
    w.rand = loadedDice([6]);
    const ctx = gctx(w);
    const g = (await startSolo(ctx, "guild", "chan", me)).game!;
    await roll(ctx, g.id, me.id);
    const first = await score(ctx, g.id, me.id, "dicey");
    expect(first.announce[0]).toMatch(/rolled a \*\*Dicey\*\*/);
    await roll(ctx, g.id, me.id);
    expect((await score(ctx, g.id, me.id, "chance")).message).toMatch(/have to use \*\*Sixes\*\*/);
    const second = await score(ctx, g.id, me.id, "sixes");
    expect(second.announce[0]).toMatch(/another \*\*Dicey\*\*! \+100/);
    expect(second.player!.dicey_bonus).toBe(1);
  });

  it("quitting a solo game doesn't count", async () => {
    const w = world();
    const ctx = gctx(w);
    const g = (await startSolo(ctx, "guild", "chan", me)).game!;
    expect((await quit(ctx, g.id, me.id)).ok).toBe(true);
    expect((await w.store.getGame(g.id))!.status).toBe("cancelled");
    expect((await w.store.stats("guild", me.id)).games).toBe(0);
  });
});

describe("party game", () => {
  it("runs a lobby, lets everyone play at their own pace, and ranks them", async () => {
    const w = world();
    const ctx = gctx(w);
    const g = (await openParty(ctx, "guild", "chan", me)).game!;
    expect((await startParty(ctx, g.id, me)).message).toMatch(/at least one more/);
    expect((await joinParty(ctx, g.id, you)).ok).toBe(true);
    expect((await joinParty(ctx, g.id, you)).message).toMatch(/already in/);
    expect((await startParty(ctx, g.id, you)).message).toMatch(/Only the host/);
    expect((await roll(ctx, g.id, me.id)).message).toMatch(/hasn't started/);
    expect((await startParty(ctx, g.id, me)).ok).toBe(true);
    expect((await joinParty(ctx, g.id, { id: "3", name: "Late" })).ok).toBe(false);

    w.rand = loadedDice([6]); // Dallas gets sixes
    const done1 = await playOut(gctx(w), g.id, me.id);
    expect(done1.announce.join()).toMatch(/Still playing: Sylvia/);
    w.rand = loadedDice([1]); // Sylvia gets ones
    const done2 = await playOut(gctx(w), g.id, you.id);
    expect(done2.announce.join()).toMatch(/<@1> wins the Dicey party/);
    expect((await w.store.getGame(g.id))!.status).toBe("finished");
    expect((await w.store.stats("guild", me.id)).wins).toBe(1);
    expect((await w.store.stats("guild", you.id)).wins).toBe(0);
    expect((await w.store.stats("guild", you.id)).partyGames).toBe(1);
    const board = await w.store.leaderboard("guild", "wins");
    expect(board.map((r) => r.user_id)).toEqual(["1"]);
  });

  it("ends when the last player still going quits", async () => {
    const w = world();
    const ctx = gctx(w);
    const g = (await openParty(ctx, "guild", "chan", me)).game!;
    await joinParty(ctx, g.id, you);
    await startParty(ctx, g.id, me);
    await playOut(ctx, g.id, me.id);
    const q = await quit(ctx, g.id, you.id);
    expect(q.announce.join()).toMatch(/Sylvia\*\* left/);
    expect(q.announce.join()).toMatch(/<@1> wins/);
    expect((await w.store.stats("guild", you.id)).games).toBe(0);
  });

  it("the host leaving the lobby closes it", async () => {
    const w = world();
    const ctx = gctx(w);
    const g = (await openParty(ctx, "guild", "chan", me)).game!;
    await joinParty(ctx, g.id, you);
    await quit(ctx, g.id, me.id);
    expect((await w.store.getGame(g.id))!.status).toBe("cancelled");
  });

  it("fills up at 6", async () => {
    const w = world();
    const ctx = gctx(w);
    const g = (await openParty(ctx, "guild", "chan", me)).game!;
    for (let n = 2; n <= 6; n++) expect((await joinParty(ctx, g.id, { id: String(n), name: `P${n}` })).ok).toBe(true);
    expect((await joinParty(ctx, g.id, { id: "7", name: "P7" })).message).toMatch(/full/);
  });

  it("the sweep ends a game nobody touched for a week", async () => {
    const w = world();
    const ctx = gctx(w);
    const g = (await openParty(ctx, "guild", "chan", me)).game!;
    await joinParty(ctx, g.id, you);
    await startParty(ctx, g.id, me);
    await playOut(ctx, g.id, me.id);
    const lobby = (await openParty(ctx, "guild", "chan2", { id: "9", name: "Nine" })).game!;
    const notes = await sweep({ ...ctx, now: w.now + IDLE_GAME_MS + 1 });
    expect(notes[0].channelId).toBe("chan");
    expect(notes[0].text).toMatch(/<@1> wins/);
    expect((await w.store.getGame(lobby.id))!.status).toBe("cancelled");
  });
});
