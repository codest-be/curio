import type { Database } from "bun:sqlite";

/** How far each episode was heard: seconds from the start, or done. */
export type Progress = Record<string, { seconds: number; done: boolean }>;

export const heard = (db: Database): Progress =>
  Object.fromEntries((db.query("select item_id, seconds, done from progress").all() as { item_id: string; seconds: number; done: number }[]).map((r) => [r.item_id, { seconds: r.seconds, done: r.done === 1 }]));

/** False when there is no such item. */
export function setHeard(db: Database, id: string, at: number | "done", now: Date): boolean {
  if (!db.query("select 1 from items where id = ?").get(id)) return false;
  db.run("insert or replace into progress (item_id, seconds, done, heard_at) values (?, ?, ?, ?)", [id, at === "done" ? 0 : at, at === "done" ? 1 : 0, now.toISOString()]);
  return true;
}
