import type { Database } from "bun:sqlite";
import { listTitle } from "../look/titles.ts";
import { safeHref } from "./render/html.ts";
import type { Item } from "./types.ts";

/** What the page needs to show an item under Saved. `date` is the day it was picked, null when it was left out, or when `up --fresh` dropped it. */
export type Saved = { id: string; url: string; title: string; source: string; kind: Item["kind"]; minutes: number | null; date: string | null };

export const asSaved = (item: Pick<Item, "id" | "url" | "title" | "sourceName" | "kind" | "minutes">, date: string | null): Saved => ({
  id: item.id, url: safeHref(item.url), title: listTitle(item.title), source: item.sourceName, kind: item.kind, minutes: item.minutes, date,
});

export const savedItems = (db: Database): Saved[] =>
  (db.query(`select i.id, i.url, i.title, i.source_name as sourceName, i.kind, i.minutes, (select max(date) from picks where item_id = i.id) as date
    from saves s join items i on i.id = s.item_id order by s.saved_at desc, s.rowid desc`).all() as (Item & { date: string | null })[]).map((r) => asSaved(r, r.date));

/** False when there is no such item. Saying it twice changes nothing, so two devices cannot undo each other by accident. */
export function setSaved(db: Database, id: string, on: boolean, now: Date): boolean {
  if (!db.query("select 1 from items where id = ?").get(id)) return false;
  if (on) db.run("insert into saves (item_id, saved_at) values (?, ?) on conflict do nothing", [id, now.toISOString()]);
  else db.run("delete from saves where item_id = ?", [id]);
  return true;
}
