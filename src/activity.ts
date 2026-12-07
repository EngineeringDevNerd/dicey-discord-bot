// The server side of the pop-up board (a Discord Activity).
//
// The board is a small web page in public/ that Discord shows inside the
// chat. It talks to these /api/ endpoints. Every action goes through the same
// game code as the slash commands and buttons (src/game.ts), and anything
// worth announcing is posted in the channel by the bot.

import { Store, type Game, type Player } from "./db";
import { postToChannel } from "./discord";
import { hold, joinParty, leaveParty, openParty, quit, roll, score, startParty, startSolo, type GameCtx, type Outcome } from "./game";
import { lobbyMessage } from "./handlers";
import { boxesFilled, secureRandom, totals, type Card } from "./rules";

export interface ActivityEnv {
  DB: D1Database;
  /** The app's Application ID (also its OAuth2 client ID), from wrangler.toml. */
  DISCORD_APPLICATION_ID?: string;
  /** Secret: OAuth2 client secret, from the Developer Portal's OAuth2 page. */
  DISCORD_CLIENT_SECRET?: string;
  /** Secret: the bot token, so things done on the board can be announced in the channel. */
  DISCORD_BOT_TOKEN?: string;
  /** Only for local testing: "1" allows signing in without Discord. Never set this on Cloudflare. */
  DEV_LOGIN?: string;
}

/** Keep a finished game on screen for this long, so players see how it ended. */
const RECENT_MS = 30 * 60_000;
const SESSION_MS = 12 * 3600_000;

export interface SessionUser {
  id: string;
  name: string;
}

// ---------- Sessions ----------
// After Discord signs the player in, we hand the page a small signed ticket
// saying who they are, so we don't have to ask Discord on every request.

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data))));
}

export async function makeSession(secret: string, user: SessionUser, now: number): Promise<string> {
  const body = b64url(new TextEncoder().encode(JSON.stringify({ ...user, exp: now + SESSION_MS })));
  return `${body}.${await hmac(secret, body)}`;
}

export async function readSession(secret: string, token: string | null, now: number): Promise<SessionUser | null> {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig || (await hmac(secret, body)) !== sig) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(fromB64url(body))) as SessionUser & { exp: number };
    if (typeof data.id !== "string" || data.exp < now) return null;
    return { id: data.id, name: data.name };
  } catch {
    return null;
  }
}

// ---------- What the page shows ----------

export interface PlayerView {
  id: string;
  name: string;
  status: Player["status"];
  dice: number[];
  held: boolean[];
  rolls: number;
  card: Card;
  diceyBonus: number;
  total: number;
  filled: number;
}

export interface GameView {
  id: string;
  mode: Game["mode"];
  status: Game["status"];
  hostId: string;
  players: PlayerView[];
}

export interface BoardState {
  me: SessionUser;
  now: number;
  /** Your game in this channel (going, or just finished). */
  game: GameView | null;
  /** Parties in this channel waiting for players. */
  lobbies: GameView[];
}

const playerView = (p: Player): PlayerView => ({
  id: p.user_id, name: p.name, status: p.status, dice: p.dice, held: p.held, rolls: p.rolls, card: p.card,
  diceyBonus: p.dicey_bonus, total: totals(p.card, p.dicey_bonus).total, filled: boxesFilled(p.card),
});

async function gameView(store: Store, g: Game): Promise<GameView> {
  return { id: g.id, mode: g.mode, status: g.status, hostId: g.host_id, players: (await store.players(g.id)).map(playerView) };
}

export async function boardState(store: Store, user: SessionUser, channelId: string, now: number): Promise<BoardState> {
  const latest = await store.latest(channelId, user.id);
  const showLatest = latest && (latest.game.status === "lobby" || latest.game.status === "active" || (latest.game.ended_at ?? 0) > now - RECENT_MS);
  const lobbies = (await store.lobbies(channelId)).filter((g) => g.id !== latest?.game.id);
  return {
    me: user,
    now,
    game: showLatest ? await gameView(store, latest!.game) : null,
    lobbies: await Promise.all(lobbies.map((g) => gameView(store, g))),
  };
}

// ---------- Actions ----------

export interface ActionBody {
  action: "solo" | "party" | "join" | "leave" | "start" | "roll" | "hold" | "score" | "quit";
  guild?: string;
  channel?: string;
  game?: string;
  /** For hold: all five flags. */
  held?: boolean[];
  /** For score: the box. */
  box?: string;
}

export async function runAction(ctx: GameCtx, user: SessionUser, body: ActionBody): Promise<Outcome> {
  const guild = body.guild!;
  const channel = body.channel!;
  const id = body.game ?? "";
  switch (body.action) {
    case "solo": return startSolo(ctx, guild, channel, user);
    case "party": return openParty(ctx, guild, channel, user);
    case "join": return joinParty(ctx, id, user);
    case "leave": return leaveParty(ctx, id, user);
    case "start": return startParty(ctx, id, user);
    case "roll": return roll(ctx, id, user.id);
    case "hold": return hold(ctx, id, user.id, body.held ?? []);
    case "score": return score(ctx, id, user.id, body.box ?? "");
    case "quit": return quit(ctx, id, user.id);
    default: return { ok: false, message: "Unknown action.", announce: [] };
  }
}

/** Messages to post in the channel after an action on the board. */
export async function channelPosts(store: Store, body: ActionBody, o: Outcome, user: SessionUser): Promise<Array<{ content: string; components?: unknown[]; ping?: string[] }>> {
  const posts: Array<{ content: string; components?: unknown[]; ping?: string[] }> = o.announce.map((content) => ({ content }));
  if (!o.ok || !o.game) return posts;
  if (body.action === "party") {
    // So people who don't use the board can join from chat.
    const m = await lobbyMessage(store, o.game);
    posts.unshift(m);
  }
  if (body.action === "start") {
    const game = (await store.getGame(o.game.id)) ?? o.game;
    const m = await lobbyMessage(store, game);
    const ids = (await store.players(game.id)).map((p) => p.user_id);
    posts.unshift({ content: `${m.content}\n${ids.map((x) => `<@${x}>`).join(" ")}, it's on!`, components: m.components, ping: ids.filter((x) => x !== user.id) });
  }
  return posts;
}

// ---------- HTTP ----------

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export async function handleApi(
  request: Request,
  env: ActivityEnv,
  path: string,
  ctx: { waitUntil(p: Promise<unknown>): void },
  now = Date.now(),
  rand: () => number = secureRandom,
): Promise<Response> {
  const store = new Store(env.DB);
  const appId = env.DISCORD_APPLICATION_ID ?? "";
  const secret = env.DISCORD_CLIENT_SECRET ?? "";

  if (path === "/api/config") return jsonRes({ clientId: appId, dev: env.DEV_LOGIN === "1" });

  if (path === "/api/token" && request.method === "POST") {
    if (!appId || !secret) return jsonRes({ error: "The board isn't set up yet (missing client secret). See the README." }, 500);
    const { code } = (await request.json().catch(() => ({}))) as { code?: string };
    if (!code) return jsonRes({ error: "Missing code" }, 400);
    const tokenRes = await fetch("https://discord.com/api/v10/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: appId, client_secret: secret, grant_type: "authorization_code", code }),
    });
    if (!tokenRes.ok) {
      console.error("OAuth token exchange failed", tokenRes.status, await tokenRes.text());
      return jsonRes({ error: "Discord sign-in failed" }, 401);
    }
    const { access_token } = (await tokenRes.json()) as { access_token: string };
    const meRes = await fetch("https://discord.com/api/v10/users/@me", { headers: { authorization: `Bearer ${access_token}` } });
    if (!meRes.ok) return jsonRes({ error: "Discord sign-in failed" }, 401);
    const me = (await meRes.json()) as { id: string; username: string; global_name?: string | null };
    const user = { id: me.id, name: me.global_name || me.username };
    return jsonRes({ access_token, session: await makeSession(secret, user, now), user });
  }

  if (path === "/api/dev-session" && request.method === "POST") {
    if (env.DEV_LOGIN !== "1") return jsonRes({ error: "Not found" }, 404);
    const { id, name } = (await request.json()) as SessionUser;
    return jsonRes({ session: await makeSession(secret || "dev", { id, name }, now), user: { id, name } });
  }

  const signingKey = secret || (env.DEV_LOGIN === "1" ? "dev" : "");
  if (!signingKey) return jsonRes({ error: "The board isn't set up yet (missing client secret). See the README." }, 500);
  const user = await readSession(signingKey, request.headers.get("x-session"), now);
  if (!user) return jsonRes({ error: "Please reopen the board." }, 401);

  const url = new URL(request.url);
  if (path === "/api/state" && request.method === "GET") {
    const channel = url.searchParams.get("channel");
    if (!channel) return jsonRes({ error: "Open the board from a server channel." }, 400);
    return jsonRes(await boardState(store, user, channel, now));
  }

  if (path === "/api/action" && request.method === "POST") {
    const body = (await request.json().catch(() => null)) as ActionBody | null;
    if (!body?.guild || !body.channel) return jsonRes({ error: "Open the board from a server channel." }, 400);
    const outcome = await runAction({ store, now, rand }, user, body);
    const posts = await channelPosts(store, body, outcome, user);
    const botToken = env.DISCORD_BOT_TOKEN;
    if (posts.length) {
      if (!botToken) console.warn("DISCORD_BOT_TOKEN isn't set, so things done on the board aren't announced in the channel");
      else
        ctx.waitUntil(
          (async () => {
            for (const p of posts) await postToChannel(botToken, body.channel!, { content: p.content, components: p.components, allowed_mentions: { parse: [], users: p.ping ?? [] } });
          })(),
        );
    }
    return jsonRes({ ok: outcome.ok, message: outcome.message, state: await boardState(store, user, body.channel, now) });
  }

  return jsonRes({ error: "Not found" }, 404);
}
