import type { Database } from "bun:sqlite";
import { listTitle } from "../look/titles.ts";
import { safeHref } from "./render/html.ts";
import { blockedHost } from "./net.ts";
import type { Item } from "./types.ts";

/** What the player needs of an episode. One that was left out has no page here, so `page` is the publisher's. */
export type Episode = { id: string; title: string; source: string; sound: string; minutes: number | null; page?: string };
type Sounding = Pick<Item, "id" | "url" | "title" | "sourceName" | "sourceUrl" | "kind" | "minutes" | "audioUrl">;

/** A recording on a private address is offered only from the feed's own host, which a person opened with "allow host:". */
const sameHost = (a: string, b: string) => {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
};

/** A page on https may not play http. */
export function soundOf(item: Sounding, left = false): Episode | null {
  const sound = item.kind === "episode" ? safeHref(item.audioUrl ?? "").replace(/^http:/i, "https:") : "";
  if (!sound || (blockedHost(new URL(sound).hostname) && !sameHost(sound, item.sourceUrl))) return null;
  return { id: item.id, title: listTitle(item.title), source: item.sourceName, sound, minutes: item.minutes, ...(left && { page: safeHref(item.url) }) };
}

/** What the page needs to show an item under Saved. `date` is the day it was picked, null when it was left out, or when `up --fresh` dropped it. */
export type Saved = { id: string; url: string; title: string; source: string; kind: Item["kind"]; minutes: number | null; date: string | null; listen?: Episode };

export const asSaved = (item: Sounding, date: string | null): Saved => {
  const listen = date ? null : soundOf(item, true);
  return { id: item.id, url: safeHref(item.url), title: listTitle(item.title), source: item.sourceName, kind: item.kind, minutes: item.minutes, date, ...(listen && { listen }) };
};

const ITEM = "i.id, i.url, i.title, i.source_name as sourceName, i.source_url as sourceUrl, i.audio_url as audioUrl, i.kind, i.minutes, (select max(date) from picks where item_id = i.id) as date";
type Row = Item & { date: string | null };

export const savedItems = (db: Database): Saved[] =>
  (db.query(`select ${ITEM} from saves s join items i on i.id = s.item_id order by s.saved_at desc, s.rowid desc`).all() as Row[]).map((r) => asSaved(r, r.date));

/** What was played, the latest first. A tap on an episode that is not finished goes on with it. */
export const playedItems = (db: Database): (Saved & { done: boolean })[] =>
  (db.query(`select ${ITEM}, p.done from progress p join items i on i.id = p.item_id order by p.heard_at desc`).all() as (Row & { done: number })[]).map((r) => {
    const listen = r.done ? null : soundOf(r, !r.date);
    return { ...asSaved(r, r.date), ...(listen && { listen }), done: r.done === 1 };
  });

/** False when there is no such item. Saying it twice changes nothing, so two devices cannot undo each other by accident. */
export function setSaved(db: Database, id: string, on: boolean, now: Date): boolean {
  if (!db.query("select 1 from items where id = ?").get(id)) return false;
  if (on) db.run("insert into saves (item_id, saved_at) values (?, ?) on conflict do nothing", [id, now.toISOString()]);
  else db.run("delete from saves where item_id = ?", [id]);
  return true;
}
