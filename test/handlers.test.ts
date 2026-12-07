import { describe, expect, it } from "vitest";
import { ResponseType } from "../src/discord";
import { handleCommand, handleComponent } from "../src/handlers";
import { command, isPrivate, press, text, world } from "./helpers";

type Comp = { custom_id?: string; label?: string; disabled?: boolean; options?: Array<{ label: string; value: string }>; components?: Comp[] };
const ids = (r: { data?: { components?: unknown[] } }) => ((r.data?.components ?? []) as Comp[]).flatMap((row) => row.components ?? []).map((c) => c.custom_id);
const find = (r: { data?: { components?: unknown[] } }, prefix: string) =>
  ((r.data?.components ?? []) as Comp[]).flatMap((row) => row.components ?? []).find((c) => c.custom_id?.startsWith(prefix))!;

describe("slash commands and buttons", () => {
  it("plays a solo turn from the private card", async () => {
    const w = world();
    const start = await handleCommand(w.ctx(command("1", "dicey", "solo")));
    expect(isPrivate(start)).toBe(true);
    expect(start.files?.[0].name).toBe("dicey.png");
    const rollId = find(start, "roll:").custom_id!;
    const gameId = rollId.split(":")[1];
    expect(find(start, "hold:").disabled).toBe(true);
    expect(ids(start)).not.toContain(`score:${gameId}`);

    const rolled = await handleComponent(w.ctx(press("1", rollId)));
    expect(rolled.type).toBe(ResponseType.UPDATE_MESSAGE);
    expect(text(rolled)).toMatch(/Roll 1 of 3/);
    expect(find(rolled, "hold:").disabled).toBeFalsy();
    const menu = find(rolled, "score:");
    expect(menu.options!.map((o) => o.label)).toContain("Chance: 15");

    const held = await handleComponent(w.ctx(press("1", `hold:${gameId}:0`)));
    expect(((held.data!.components as Comp[])[0].components![0] as { emoji?: { name: string } }).emoji?.name).toBe("🔒");

    const scored = await handleComponent(w.ctx(press("1", `score:${gameId}`, ["chance"])));
    expect(text(scored)).toMatch(/Chance: \*\*15\*\*/);
    expect(text(scored)).toMatch(/Turn 2 of 13/);
  });

  it("someone else's button doesn't play your game", async () => {
    const w = world();
    const start = await handleCommand(w.ctx(command("1", "dicey", "solo")));
    const rollId = find(start, "roll:").custom_id!;
    const r = await handleComponent(w.ctx(press("2", rollId)));
    expect(isPrivate(r)).toBe(true);
    expect(text(r)).toMatch(/isn't yours/);
  });

  it("runs a party lobby in the channel", async () => {
    const w = world();
    const lobby = await handleCommand(w.ctx(command("1", "dicey", "party")));
    expect(isPrivate(lobby)).toBe(false);
    const joinId = find(lobby, "join:").custom_id!;
    const gameId = joinId.split(":")[1];
    const joined = await handleComponent(w.ctx(press("2", joinId)));
    expect(text(joined)).toMatch(/Players \(2\/6\): <@1>, <@2>/);
    expect(isPrivate(await handleComponent(w.ctx(press("2", `start:${gameId}`))))).toBe(true);
    const started = await handleComponent(w.ctx(press("1", `start:${gameId}`)));
    expect(text(started)).toMatch(/is on!/);
    expect(ids(started)).toContain(`card:${gameId}`);
    expect(w.later).toHaveLength(1); // the "it's starting" ping

    const card = await handleComponent(w.ctx(press("2", `card:${gameId}`)));
    expect(isPrivate(card)).toBe(true);
    expect(text(card)).toMatch(/Standings: /);
    const scores = await handleCommand(w.ctx(command("1", "dicey", "scores")));
    expect(text(scores)).toMatch(/Dicey party scores/);
  });

  it("opens the board", async () => {
    const w = world();
    expect((await handleCommand(w.ctx(command("1", "dicey", "open")))).type).toBe(ResponseType.LAUNCH_ACTIVITY);
    expect((await handleComponent(w.ctx(press("1", "open")))).type).toBe(ResponseType.LAUNCH_ACTIVITY);
  });

  it("shows stats and the leaderboard", async () => {
    const w = world();
    expect(text(await handleCommand(w.ctx(command("1", "stats"))))).toMatch(/hasn't finished/);
    await w.store.finish("x", [], w.now); // no-op: game doesn't exist
    const start = await handleCommand(w.ctx(command("1", "dicey", "solo")));
    const gameId = find(start, "roll:").custom_id!.split(":")[1];
    for (const k of ["ones", "twos", "threes", "fours", "fives", "sixes", "three", "four", "house", "small", "large", "dicey", "chance"]) {
      await handleComponent(w.ctx(press("1", `roll:${gameId}`)));
      await handleComponent(w.ctx(press("1", `score:${gameId}`, [k])));
    }
    const stats = text(await handleCommand(w.ctx(command("1", "stats"))));
    expect(stats).toMatch(/Games: \*\*1\*\* \(1 solo, 0 party\)/);
    expect(stats).toMatch(/High score: \*\*\d+\*\*/);
    expect(text(await handleCommand(w.ctx(command("1", "leaderboard"))))).toMatch(/🥇 Player 1: \*\*\d+\*\*/);
    expect(text(await handleCommand(w.ctx(command("1", "leaderboard", undefined, { by: "average" }))))).toMatch(/need 5 finished games/);
  });
});
