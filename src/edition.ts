import type { Database } from "bun:sqlite";
import { sendable } from "./writeup.ts";
import { UserError, type Day, type Edition, type Item, type Pick, type Verdict, type WriteUp, type WriteUpState } from "./types.ts";

export const MAX_WRITE_UP_RUNS = 3;
const MAX_MISSED = 50; // the first page of a new reader leaves out hundreds

export function localDate(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

type Row = Record<string, any>;
export const toItem = (r: Row): Item => ({
  id: r.id, url: r.url, sourceUrl: r.source_url, sourceName: r.source_name, title: r.title, teaser: r.teaser,
  text: r.text, kind: r.kind, minutes: r.minutes, publishedAt: r.published_at, firstSeenAt: r.first_seen_at,
  transcriptUrl: r.transcript_url, audioUrl: r.audio_url, transcript: r.transcript, unheard: r.unheard,
});

// What "since the last edition" means: first seen after the latest edition of an earlier day was built, so
// a week away gives a week of items. Once today's edition exists the window ends at its build time, so
// explain and a rerun see the same items the freeze saw; `fresh` looks up to now again. What a person saved
// by hand (`curio save`) is never picked: they have it already.
export function windowItems(db: Database, date: string, now: Date, fresh = false): Item[] {
  const prev = db.query("select built_at from editions where date < ? order by date desc limit 1").get(date) as Row | null;
  const cur = fresh ? null : (db.query("select built_at from editions where date = ?").get(date) as Row | null);
  const rows = db
    .query("select * from items where first_seen_at > ? and first_seen_at <= ? and by_hand is null")
    .all(prev?.built_at ?? "", cur?.built_at ?? now.toISOString());
  return (rows as Row[]).map(toItem);
}

function why(v: Verdict, position: number, all: Verdict[]): string {
  if (v.rule?.kind === "want") return `You asked for "${v.rule.words}"`;
  const open = all.filter((x) => x.outcome !== "muted");
  if (position === 1 && open.length > 1) return `The newest of ${open.length} new items`;
  const same = open.filter((x) => x.item.sourceUrl === v.item.sourceUrl).length;
  return same > 1 ? `One of ${same} new from ${v.item.sourceName}` : `New from ${v.item.sourceName}`;
}

// First call of a day freezes; later calls change nothing. `fresh` is the only way to re-pick.
export function freeze(db: Database, date: string, verdicts: Verdict[], now: Date, fresh = false): void {
  db.transaction(() => {
    if (fresh) {
      for (const table of ["picks", "missed"]) db.run(`delete from ${table} where date = ?`, [date]);
      db.run("delete from editions where date = ?", [date]);
    }
    if (db.query("select 1 from editions where date = ?").get(date)) return;
    const picked = verdicts.filter((v) => v.outcome === "picked");
    db.run("insert into editions (date, built_at, left_out) values (?, ?, ?)", [date, now.toISOString(), verdicts.length - picked.length]);
    picked.forEach((v, i) => db.run("insert into picks (date, item_id, position, why) values (?, ?, ?, ?)", [date, v.item.id, i + 1, why(v, i + 1, verdicts)]));
    const nearest = ["over the cap", "enough from this source"].flatMap((outcome) => verdicts.filter((v) => v.outcome === outcome));
    nearest.slice(0, MAX_MISSED).forEach((v, i) => db.run("insert into missed (date, item_id, position) values (?, ?, ?)", [date, v.item.id, i + 1]));
  })();
}

// The order on the page: the first pick, then the groups of the day, then the rest. `keep 2` counts the same way.
function inOrder(picks: Pick[], day: Day | null): Pick[] {
  const named = day?.groups.flatMap((g) => g.takes.map((t) => t.id)) ?? [];
  const place = (p: Pick) => (p === picks[0] ? -1 : named.includes(p.item.id) ? named.indexOf(p.item.id) : named.length);
  return [...picks].sort((a, b) => place(a) - place(b)).map((p, i) => ({ ...p, position: i + 1 }));
}

export function loadEdition(db: Database, date: string): Edition | null {
  const e = db.query("select * from editions where date = ?").get(date) as Row | null;
  if (!e) return null;
  const rows = db
    .query("select i.*, p.position, p.why, p.in_short, p.takeaways_json from picks p join items i on i.id = p.item_id where p.date = ? order by p.position")
    .all(date) as Row[];
  const picks: Pick[] = rows.map((r) => ({
    item: toItem(r),
    position: r.position,
    why: r.why,
    writeUp: r.in_short == null ? null : { itemId: r.id, inShort: r.in_short, takeaways: JSON.parse(r.takeaways_json ?? "[]") },
  }));
  const day = e.day_json ? (JSON.parse(e.day_json) as Day) : null;
  const missed = db.query("select i.* from missed m join items i on i.id = m.item_id where m.date = ? order by m.position").all(date) as Row[];
  const missing = picks.some((p) => !p.writeUp && sendable([p.item]).length);
  const writeUps: WriteUpState = !missing ? "ok" : e.write_up_runs >= MAX_WRITE_UP_RUNS ? "teasers only" : "pending";
  const failed = db.query("select name, url, last_error from sources where last_error is not null order by url").all() as Row[];
  const busy = db
    .query("select name, url from sources where rest_until > ?1 and (last_ok_at is null or last_ok_at < ?1) and last_error is null order by name, url")
    .all(e.built_at) as Row[];
  return {
    date, builtAt: e.built_at, picks: inOrder(picks, day), leftOut: e.left_out, missed: missed.map(toItem), day, writeUps, writeUpNote: e.write_up_note,
    failedSources: failed.map((f) => ({ name: f.name ?? f.url, reason: f.last_error })),
    busySources: busy.map((s) => s.name ?? s.url),
  };
}

export const editionDates = (db: Database): string[] =>
  (db.query("select date from editions order by date desc").all() as Row[]).map((r) => r.date);

// Every call counts as one run, also a failed one (pass an empty list and the reason as the note).
export function saveWriteUps(db: Database, date: string, writeUps: WriteUp[], note: string | null, day: Day | null = null): void {
  db.transaction(() => {
    const done = db.run("update editions set write_up_runs = write_up_runs + 1, write_up_note = ?, day_json = coalesce(?, day_json) where date = ?", [note, day && JSON.stringify(day), date]);
    if (!done.changes) throw new UserError(`No edition for ${date}.`, "Run `curio up` first.");
    for (const w of writeUps)
      db.run("update picks set in_short = ?, takeaways_json = ? where date = ? and item_id = ?", [w.inShort, JSON.stringify(w.takeaways), date, w.itemId]);
  })();
}

export const canStillWriteUp = (db: Database, date: string): boolean =>
  db.query("select 1 from editions where date = ? and write_up_runs < ?").get(date, MAX_WRITE_UP_RUNS) !== null;

export function missingWriteUps(db: Database, date: string): Item[] {
  if (!canStillWriteUp(db, date)) return [];
  const rows = db
    .query("select i.* from picks p join items i on i.id = p.item_id where p.date = ? and p.in_short is null order by p.position")
    .all(date) as Row[];
  return sendable(rows.map(toItem)).map((s) => s.item);
}
