// The pop-up board (a Discord Activity). Built into public/app.js by
// `npm run build`. It signs the player in through Discord, then shows your
// dice and scorecard. Tap dice to hold them, roll, and tap a box to score.
// Every action goes to the same server code as the slash commands.

import { DiscordSDK } from "@discord/embedded-app-sdk";
import {
  CATEGORIES, ROLLS_PER_TURN, TURNS, UPPER_BONUS_AT, allowedCategories, pointsFor, totals,
  type Card, type CategoryKey,
} from "../src/rules";

interface PlayerView {
  id: string;
  name: string;
  status: "playing" | "done" | "quit";
  dice: number[];
  held: boolean[];
  rolls: number;
  card: Card;
  diceyBonus: number;
  total: number;
  filled: number;
}

interface GameView {
  id: string;
  mode: "solo" | "party";
  status: "lobby" | "active" | "finished" | "cancelled";
  hostId: string;
  players: PlayerView[];
}

interface State {
  me: { id: string; name: string };
  now: number;
  game: GameView | null;
  lobbies: GameView[];
}

// ---------- Talking to the server ----------

const params = new URLSearchParams(location.search);
const inDiscord = params.has("frame_id");
// Inside Discord, requests to our own server go through Discord's proxy.
const API = inDiscord ? "/.proxy/api" : "/api";
let session = "";
let guildId = "";
let channelId = "";

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-session": session },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

async function signIn(): Promise<void> {
  const config = await api<{ clientId: string; dev: boolean }>("/config");
  if (!inDiscord) {
    // Local testing only (the server refuses this unless DEV_LOGIN is on).
    if (!config.dev) throw new Error("Open Dicey's board from Discord: press “Open board” under a game, or use /dicey open.");
    const id = params.get("user") ?? "dev";
    const res = await api<{ session: string }>("/dev-session", { id, name: params.get("name") ?? id });
    session = res.session;
    guildId = params.get("guild") ?? "guild";
    channelId = params.get("channel") ?? "chan";
    return;
  }
  const sdk = new DiscordSDK(config.clientId);
  await sdk.ready();
  if (!sdk.guildId || !sdk.channelId) throw new Error("Open the board from a channel in a server.");
  guildId = sdk.guildId;
  channelId = sdk.channelId;
  const { code } = await sdk.commands.authorize({ client_id: config.clientId, response_type: "code", state: "", prompt: "none", scope: ["identify"] });
  const res = await api<{ access_token: string; session: string }>("/token", { code });
  session = res.session;
  await sdk.commands.authenticate({ access_token: res.access_token });
}

// ---------- Screen state ----------

let state: State | null = null;
/** Whose card is showing (party games): a player id. Defaults to you. */
let viewing = "";
let busy = false;
let rolling = false;
/** Random faces shown while the dice tumble. */
let spinFaces: number[] | null = null;
/** A box tapped once; a second tap scores it. */
let armed: CategoryKey | null = null;
let quitArmed = false;

const $ = (sel: string) => document.querySelector(sel) as HTMLElement;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function toast(text: string, ms = 3500): void {
  const el = $("#toast");
  // Discord formatting doesn't mean anything here.
  el.textContent = text.replace(/\*\*/g, "").replace(/<@!?(\d+)>/g, "@player").replace(/`/g, "");
  el.classList.add("show");
  clearTimeout((toast as unknown as { t?: number }).t);
  (toast as unknown as { t?: number }).t = window.setTimeout(() => el.classList.remove("show"), ms);
}

const mePlayer = (): PlayerView | null => state?.game?.players.find((p) => p.id === state!.me.id) ?? null;
const canPlay = () => state?.game?.status === "active" && mePlayer()?.status === "playing";

// ---------- Drawing ----------

const PIP_SPOTS: Record<number, number[]> = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };

function dieHtml(face: number, i: number, held: boolean, clickable: boolean, spin: boolean): string {
  const pips = Array.from({ length: 9 }, (_, k) => `<span class="${PIP_SPOTS[face]?.includes(k) ? "pip" : ""}"></span>`).join("");
  const cls = ["die", face ? "" : "blank", held ? "held" : "", clickable ? "tap" : "", spin ? "spin" : ""].join(" ");
  return `<button class="${cls}" data-die="${i}" ${clickable ? "" : "disabled"} aria-label="${face ? `Die showing ${face}${held ? ", held" : ""}` : "Not rolled yet"}">${pips}</button>`;
}

function render(): void {
  const app = $("#app");
  if (!state) return;
  const g = state.game;
  if (!g || g.status === "cancelled") return renderStart(app);
  if (g.status === "lobby") return renderLobby(app, g);
  renderGame(app, g);
}

function renderStart(app: HTMLElement): void {
  const lobbies = state!.lobbies
    .map((l) => {
      const host = l.players.find((p) => p.id === l.hostId)?.name ?? "Someone";
      return `<div class="card row between"><div><b>${esc(host)}'s party</b><div class="muted">${l.players.length} of 6 players: ${l.players.map((p) => esc(p.name)).join(", ")}</div></div><button class="b primary" data-join="${l.id}">Join</button></div>`;
    })
    .join("");
  app.innerHTML = `
    <div class="center">
      <div class="start">
        <h1>🎲 Dicey</h1>
        <p class="muted">Roll five dice up to three times a turn, hold the ones you like, and fill all 13 boxes for the highest score.</p>
        <div class="btns"><button class="b primary big" id="solo">Play solo</button><button class="b big" id="party">Start a party</button></div>
        ${lobbies ? `<h2>Parties you can join</h2>${lobbies}` : ""}
        <p class="muted small">In a party, everyone plays their own card at their own pace, and the highest total wins.</p>
      </div>
    </div>`;
  $("#solo").onclick = () => void send({ action: "solo" });
  $("#party").onclick = () => void send({ action: "party" });
  app.querySelectorAll<HTMLElement>("[data-join]").forEach((b) => (b.onclick = () => void send({ action: "join", game: b.dataset.join })));
}

function renderLobby(app: HTMLElement, g: GameView): void {
  const host = g.hostId === state!.me.id;
  app.innerHTML = `
    <div class="center">
      <div class="start">
        <h1>🎲 Dicey party</h1>
        <div class="card">
          <div class="muted small">Players (${g.players.length}/6)</div>
          ${g.players.map((p) => `<div class="pl">${esc(p.name)}${p.id === g.hostId ? ' <span class="tag">host</span>' : ""}</div>`).join("")}
        </div>
        <p class="muted small">${host ? (g.players.length < 2 ? "Waiting for someone to join. They can press Join in the channel or open the board." : "Start when everyone's in.") : "Waiting for the host to start."}</p>
        <div class="btns">
          ${host ? `<button class="b primary big" id="start" ${g.players.length < 2 ? "disabled" : ""}>Start</button>` : ""}
          <button class="b big" id="leave">${host ? "Close party" : "Leave"}</button>
        </div>
      </div>
    </div>`;
  const start = document.getElementById("start");
  if (start) start.onclick = () => void send({ action: "start", game: g.id });
  $("#leave").onclick = () => void send({ action: "leave", game: g.id });
}

function renderGame(app: HTMLElement, g: GameView): void {
  const me = mePlayer();
  const shownId = g.players.some((p) => p.id === viewing) ? viewing : me?.id ?? g.players[0].id;
  const p = g.players.find((x) => x.id === shownId)!;
  const mine = p.id === state!.me.id;
  const playing = mine && canPlay();
  const rolled = p.rolls > 0 && p.status === "playing";
  const canHold = playing && rolled && p.rolls < ROLLS_PER_TURN && !rolling;
  const left = ROLLS_PER_TURN - p.rolls;

  const tabs =
    g.mode === "party"
      ? `<div id="tabs">${g.players
          .map((x) => `<button class="tab ${x.id === shownId ? "on" : ""}" data-view="${x.id}">${x.id === state!.me.id ? "You" : esc(x.name)} · ${x.total}${x.status === "done" ? " ✓" : x.status === "quit" ? " ✗" : ""}</button>`)
          .join("")}</div>`
      : "";

  const over = g.status === "finished";
  let status: string;
  if (over) status = g.mode === "party" ? partyResult(g) : `Game over! Final score <b>${p.total}</b>.`;
  else if (p.status === "done") status = mine ? "Your card is full! Waiting on the others." : `${esc(p.name)} is done.`;
  else if (p.status === "quit") status = `${esc(p.name)} left the game.`;
  else if (!mine) status = `Watching ${esc(p.name)} · Turn ${p.filled + 1} of ${TURNS}`;
  else if (!rolled) status = `Turn ${p.filled + 1} of ${TURNS}. Roll the dice!`;
  else if (left) status = `Turn ${p.filled + 1} of ${TURNS} · Tap dice to hold them, roll again, or tap a box to score.`;
  else status = `Turn ${p.filled + 1} of ${TURNS} · No rolls left. Tap a box to score.`;

  const faces = mine && spinFaces ? spinFaces : p.dice;
  const dice = faces.map((d, i) => dieHtml(rolled || (mine && spinFaces) ? d : 0, i, rolled && p.held[i], canHold, !!(mine && spinFaces) && !(rolled && p.held[i]))).join("");
  const rollBtn = playing
    ? `<button class="b primary big" id="roll" ${left === 0 || rolling ? "disabled" : ""}>🎲 ${!rolled ? "Roll" : left ? `Roll again <span class="sub">${left} left</span>` : "No rolls left"}</button>`
    : over
      ? `<div class="btns"><button class="b primary big" id="again">Play solo again</button><button class="b big" id="newparty">New party</button></div>`
      : "";

  app.innerHTML = `
    ${tabs}
    <div id="main">
      <div class="play">
        <div id="status">${status}</div>
        <div id="tray">${dice}</div>
        <div class="rollrow">${rollBtn}</div>
      </div>
      <div class="sheet">${cardHtml(p, playing && rolled && !rolling)}</div>
    </div>
    ${playing ? `<div class="foot"><button class="link" id="quit">${quitArmed ? "Tap again to quit this game" : "Quit game"}</button></div>` : ""}`;

  app.querySelectorAll<HTMLElement>("[data-view]").forEach((b) => (b.onclick = () => { viewing = b.dataset.view!; armed = null; render(); }));
  app.querySelectorAll<HTMLElement>(".die.tap").forEach((b) => (b.onclick = () => toggleHold(Number(b.dataset.die))));
  app.querySelectorAll<HTMLElement>("[data-box]").forEach((b) => (b.onclick = () => tapBox(b.dataset.box as CategoryKey)));
  document.getElementById("roll")?.addEventListener("click", () => void doRoll());
  document.getElementById("again")?.addEventListener("click", () => void send({ action: "solo" }));
  document.getElementById("newparty")?.addEventListener("click", () => void send({ action: "party" }));
  document.getElementById("quit")?.addEventListener("click", () => {
    if (!quitArmed) {
      quitArmed = true;
      render();
      setTimeout(() => { quitArmed = false; render(); }, 3000);
      return;
    }
    quitArmed = false;
    void send({ action: "quit", game: g.id });
  });
}

function partyResult(g: GameView): string {
  const rows = g.players.filter((p) => p.status === "done").sort((a, b) => b.total - a.total);
  if (!rows.length) return "Game over.";
  const top = rows[0].total;
  const winners = rows.filter((r) => r.total === top).map((r) => (r.id === state!.me.id ? "You" : esc(r.name)));
  return `🏆 ${winners.join(" and ")} ${winners.length > 1 || winners[0] === "You" ? "win" : "wins"} with <b>${top}</b>!`;
}

function cardHtml(p: PlayerView, scoring: boolean): string {
  const t = totals(p.card, p.diceyBonus);
  const allowed = scoring ? new Set(allowedCategories(p.card, p.dice)) : new Set<CategoryKey>();
  const box = (k: CategoryKey, name: string) => {
    const v = p.card[k];
    if (v !== null) return `<div class="box done"><span>${name}</span><b>${v}</b></div>`;
    if (allowed.has(k)) {
      const pts = pointsFor(p.card, k, p.dice);
      const on = armed === k;
      return `<button class="box can ${pts ? "" : "zero"} ${on ? "armed" : ""}" data-box="${k}"><span>${on ? `Score ${pts} here?` : name}</span><b>${pts}</b></button>`;
    }
    return `<div class="box open"><span>${name}</span><b>–</b></div>`;
  };
  const upper = CATEGORIES.filter((c) => c.upper).map((c) => box(c.key, c.name)).join("");
  const lower = CATEGORIES.filter((c) => !c.upper).map((c) => box(c.key, c.name)).join("");
  return `
    <div class="col">
      ${upper}
      <div class="box sum ${t.upperBonus ? "got" : ""}"><span>Bonus <small>${t.upper}/${UPPER_BONUS_AT}</small></span><b>${t.upperBonus ? `+${t.upperBonus}` : 0}</b></div>
    </div>
    <div class="col">
      ${lower}
      <div class="box sum ${t.diceyBonus ? "got" : ""}"><span>Dicey bonus</span><b>${t.diceyBonus ? `+${t.diceyBonus}` : 0}</b></div>
    </div>
    <div class="total">Total <b>${t.total}</b></div>`;
}

// ---------- Actions ----------

async function send(action: Record<string, unknown>, quiet = false): Promise<boolean> {
  if (busy) return false;
  busy = true;
  try {
    const res = await api<{ ok: boolean; message: string; state: State }>("/action", { ...action, guild: guildId, channel: channelId });
    if (res.message && (!quiet || !res.ok)) toast(res.message);
    state = res.state;
    if (action.action === "solo" || action.action === "party" || action.action === "join") viewing = "";
    return res.ok;
  } catch (err) {
    toast((err as Error).message);
    return false;
  } finally {
    busy = false;
    armed = null;
    render();
  }
}

function toggleHold(i: number): void {
  const me = mePlayer();
  const g = state?.game;
  if (!me || !g || busy) return;
  // Show it right away; the server confirms.
  me.held = me.held.map((h, k) => (k === i ? !h : h));
  armed = null;
  render();
  void send({ action: "hold", game: g.id, held: me.held }, true);
}

async function doRoll(): Promise<void> {
  const me = mePlayer();
  const g = state?.game;
  if (!me || !g || busy || rolling) return;
  const held = me.rolls === 0 ? [false, false, false, false, false] : me.held;
  busy = rolling = true;
  armed = null;
  // Tumble the dice while we wait for the real roll.
  const tumble = () => (spinFaces = me.dice.map((d, i) => (held[i] && me.rolls > 0 ? d : 1 + Math.floor(Math.random() * 6))));
  tumble();
  render();
  const spin = setInterval(() => { tumble(); render(); }, 70);
  try {
    const [res] = await Promise.all([
      api<{ ok: boolean; message: string; state: State }>("/action", { action: "roll", game: g.id, guild: guildId, channel: channelId }),
      new Promise((r) => setTimeout(r, 450)),
    ]);
    state = res.state;
    if (!res.ok || /Five of a kind/.test(res.message)) toast(res.message);
  } catch (err) {
    toast((err as Error).message);
  } finally {
    clearInterval(spin);
    spinFaces = null;
    busy = rolling = false;
    render();
  }
}

function tapBox(k: CategoryKey): void {
  const g = state?.game;
  if (!g || busy) return;
  if (armed !== k) {
    armed = k;
    render();
    return;
  }
  armed = null;
  void send({ action: "score", game: g.id, box: k });
}

async function refresh(): Promise<void> {
  try {
    const next = await api<State>(`/state?guild=${guildId}&channel=${channelId}`);
    if (busy || rolling) return; // our own action's answer is newer
    state = next;
    render();
  } catch (err) {
    toast((err as Error).message);
  }
}

// ---------- Start ----------

async function main(): Promise<void> {
  try {
    await signIn();
  } catch (err) {
    $("#loading").textContent = (err as Error).message || "Couldn't sign in. Close the board and open it again.";
    return;
  }
  await refresh();
  // Live updates: see other players' progress every 2 seconds.
  setInterval(() => {
    if (!busy && !rolling && !armed && document.visibilityState === "visible") void refresh();
  }, 2000);
}

void main();
