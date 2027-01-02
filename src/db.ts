import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { UserError } from "./types.ts";
import { join } from "node:path";

const SCHEMA = `
create table if not exists sources (
  url text primary key, name text, etag text, last_modified text,
  last_ok_at text, rest_until text, last_error text
);
create table if not exists items (
  id text primary key, url text not null, source_url text not null, source_name text not null,
  title text not null, teaser text not null, text text not null, kind text not null,
  minutes integer, published_at text, first_seen_at text not null,
  transcript_url text, audio_url text, transcript text, unheard text, by_hand text
);
create index if not exists items_seen on items(first_seen_at);
create table if not exists editions (
  date text primary key, built_at text not null, left_out integer not null,
  write_up_runs integer not null default 0, write_up_note text, day_json text
);
create table if not exists picks (
  date text not null references editions(date), item_id text not null references items(id),
  position integer not null, why text not null, in_short text, takeaways_json text,
  primary key (date, item_id)
);
create table if not exists missed (
  date text not null references editions(date), item_id text not null references items(id),
  position integer not null, primary key (date, item_id)
);
create table if not exists saves (
  item_id text primary key references items(id), saved_at text not null
);
create table if not exists progress (
  item_id text primary key references items(id), seconds integer not null, done integer not null, heard_at text not null
);
create table if not exists push_key (
  id integer primary key check (id = 1), key_json text not null
);
create table if not exists devices (
  endpoint text primary key, p256dh text not null, auth text not null, told text
);
`;

const backupDir = (workspace: string) => join(workspace, ".curio", "backup");

function newestBackup(workspace: string): string | null {
  if (!existsSync(backupDir(workspace))) return null;
  const files = readdirSync(backupDir(workspace)).filter((n) => n.endsWith(".sqlite")).map((n) => join(backupDir(workspace), n));
  return files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null;
}

/** One file for each day of the week, so there are never more than seven. */
export function backUp(db: Database, workspace: string, now: Date): void {
  mkdirSync(backupDir(workspace), { recursive: true });
  const day = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"][now.getDay()]!;
  const half = join(backupDir(workspace), "unfinished");
  rmSync(half, { force: true });
  db.run("vacuum into ?", [half]);
  renameSync(half, join(backupDir(workspace), `${day}.sqlite`));
}

/** The database is missing or empty, and a backup of it exists. */
export function lostDatabase(workspace: string): { file: string; saved: string } | null {
  const file = join(workspace, ".curio", "db.sqlite");
  const saved = existsSync(file) && statSync(file).size > 0 ? null : newestBackup(workspace);
  return saved ? { file, saved } : null;
}

export function openDb(workspace: string): Database {
  mkdirSync(join(workspace, ".curio"), { recursive: true, mode: 0o700 }); // what you read is not for the other people on this machine
  const file = join(workspace, ".curio", "db.sqlite");
  const saved = lostDatabase(workspace)?.saved;
  if (saved) throw new UserError(`${file} is gone, and with it your earlier pages`, `Put the last backup back: copy ${saved} to ${file}\nOr start over without it: remove the folder ${backupDir(workspace)}`);
  const db = new Database(file);
  db.run("pragma busy_timeout = 5000"); // the morning run and a tap on the page can write at the same moment
  db.run("pragma journal_mode = wal");
  db.run("pragma foreign_keys = on");
  for (const statement of SCHEMA.split(";").filter((s) => s.trim())) db.run(statement);
  const later = { items: ["transcript_url", "audio_url", "transcript", "unheard", "by_hand"], editions: ["day_json"] };
  for (const [table, columns] of Object.entries(later)) {
    const have = new Set((db.query(`pragma table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
    for (const column of columns) if (!have.has(column)) db.run(`alter table ${table} add column ${column} text`);
  }
  return db;
}
