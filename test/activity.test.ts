import { describe, expect, it } from "vitest";
import { handleApi, makeSession, readSession } from "../src/activity";
import { fakeD1 } from "./helpers";

describe("pop-up board API", () => {
  it("signs sessions and rejects tampering", async () => {
    const s = await makeSession("secret", { id: "1", name: "Dallas" }, 1000);
    expect(await readSession("secret", s, 2000)).toEqual({ id: "1", name: "Dallas" });
    expect(await readSession("other", s, 2000)).toBeNull();
    expect(await readSession("secret", s, 1000 + 13 * 3600_000)).toBeNull();
  });

  it("plays through the API and announces in the channel", async () => {
    const env = { DB: fakeD1(), DISCORD_CLIENT_SECRET: "secret", DISCORD_APPLICATION_ID: "app" };
    const waits: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
    const now = Date.UTC(2026, 11, 6);
    const session = await makeSession("secret", { id: "1", name: "Dallas" }, now);
    const call = async (path: string, body?: unknown) => {
      const req = new Request(`https://x${path}`, { method: body ? "POST" : "GET", headers: { "x-session": session }, body: body ? JSON.stringify(body) : undefined });
      const res = await handleApi(req, env, path.split("?")[0], ctx, now, () => 0.5);
      return { status: res.status, body: (await res.json()) as any };
    };
    expect((await call("/api/state?channel=c")).body.game).toBeNull();
    const started = await call("/api/action", { action: "solo", guild: "g", channel: "c" });
    expect(started.body.ok).toBe(true);
    const gameId = started.body.state.game.id;
    const rolled = await call("/api/action", { action: "roll", game: gameId, guild: "g", channel: "c" });
    expect(rolled.body.state.game.players[0].dice).toEqual([4, 4, 4, 4, 4]);
    const held = await call("/api/action", { action: "hold", game: gameId, held: [true, false, true, false, false], guild: "g", channel: "c" });
    expect(held.body.state.game.players[0].held).toEqual([true, false, true, false, false]);
    const scored = await call("/api/action", { action: "score", box: "dicey", game: gameId, guild: "g", channel: "c" });
    expect(scored.body.message).toMatch(/Dicey: \*\*50\*\*/);
    expect((await call("/api/state?channel=c", undefined)).status).toBe(200);
    // Without a session: refused.
    const anon = await handleApi(new Request("https://x/api/state?channel=c"), env, "/api/state", ctx, now);
    expect(anon.status).toBe(401);
  });
});
