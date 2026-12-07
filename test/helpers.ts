/// <reference types="node" />
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { Store } from "../src/db";
import type { Ctx } from "../src/handlers";
import type { Interaction, Reply } from "../src/discord";

/** Just enough of Cloudflare's D1 API, on an in-memory SQLite database, to run the Store's real SQL. */
export function fakeD1(): D1Database {
  const sqlite = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").sort()) sqlite.exec(readFileSync(`migrations/${f}`, "utf8"));
  const statement = (sql: string, params: unknown[] = []) => {
    const run = () => {
      const r = sqlite.prepare(sql).run(...(params as never[]));
      return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    };
    return {
      bind: (...p: unknown[]) => statement(sql, p),
      first: async () => (sqlite.prepare(sql).get(...(params as never[])) as unknown) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...(params as never[])) }),
      run: async () => run(),
      runNow: run,
    };
  };
  return {
    prepare: (sql: string) => statement(sql),
    batch: async (stmts: Array<{ runNow: () => unknown }>) => {
      sqlite.exec("BEGIN");
      try {
        const out = stmts.map((s) => s.runNow());
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Database;
}

export const user = (id: string) => ({ id, username: `user${id}`, global_name: `Player ${id}` });

type Opt = { name: string; type: number; value?: unknown; options?: Opt[] };

/** Build a slash command interaction like Discord sends. `sub` is the subcommand, if any. */
export function command(userId: string, name: string, sub?: string, values: Record<string, unknown> = {}): Interaction {
  const inner: Opt[] = Object.entries(values).map(([k, v]) => ({ name: k, type: 3, value: v }));
  return {
    id: "i", application_id: "app", type: 2, token: "tok", guild_id: "guild", channel_id: "chan",
    member: { user: user(userId) },
    data: { name, options: sub ? [{ name: sub, type: 1, options: inner }] : inner },
  } as Interaction;
}

export function press(userId: string, customId: string, values?: string[]): Interaction {
  return { id: "i", application_id: "app", type: 3, token: "tok", guild_id: "guild", channel_id: "chan", member: { user: user(userId) }, data: { custom_id: customId, values } } as Interaction;
}

/** Dice that come up in this order, over and over. 1..6 */
export function loadedDice(faces: number[]): () => number {
  let n = 0;
  return () => (faces[n++ % faces.length] - 1) / 6 + 0.01;
}

export interface TestWorld {
  store: Store;
  now: number;
  rand: () => number;
  later: Array<() => Promise<unknown>>;
  ctx(i: Interaction): Ctx;
}

export function world(): TestWorld {
  const w: TestWorld = {
    store: new Store(fakeD1()),
    now: Date.UTC(2026, 11, 6, 18, 0, 0),
    rand: loadedDice([1, 2, 3, 4, 5, 6]),
    later: [],
    ctx: (i) => ({ store: w.store, interaction: i, later: (t) => w.later.push(t), now: w.now, rand: w.rand }),
  };
  return w;
}

export const text = (r: Reply) => r.data?.content ?? "";
export const isPrivate = (r: Reply) => ((r.data?.flags ?? 0) & 64) !== 0;
