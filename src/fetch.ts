import type { Database } from "bun:sqlite";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { itemId } from "./canonical.ts";
import { clip, decodeFeed, htmlToText, oneLine, parseFeed, type FeedEntry, readingMinutes } from "./feed.ts";
import { blockedHost, guardedFetch, NetError } from "./net.ts";
import { captionsOn } from "./transcript.ts";
import type { FetchReport, Item, Source } from "./types.ts";
import { channelOf, newVideos } from "./youtube.ts";

const CONCURRENCY = 4;
const NEWEST = 10;
const PER_SOURCE = 50;
const MIN_REST_MS = 30 * 60_000;
const MAX_REST_MS = 6 * 3_600_000;
const MAX_FEED = 16 * 1024 * 1024; // a feed takes about 75 times its size in memory while it is read; the largest real one seen is 13 MB
const MAX_DEPTH = 200; // and with the cube of this; a page people read has some 30
const MAX_ELEMENTS = 6000; // Readability gets slower with the square of this, and nothing can interrupt it
const DAY = 24 * 3_600_000;

// source url -> host:port a person opted into with `allow host:`; fillTeasers has only Items, so it asks here
const allowedHosts = new Map<string, string>();

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

async function pool<T>(jobs: T[], run: (job: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, async () => {
    while (next < jobs.length) await run(jobs[next++]!);
  }));
}

function retryAfterMs(value: string | null, now: Date): number {
  if (!value) return 0;
  const secs = Number(value);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(value) - now.getTime();
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

const plainWords = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function chooseEntries(entries: FeedEntry[], lastOkAt: string | null, now: Date): FeedEntry[] {
  const nowIso = now.toISOString();
  const dated = entries.map((e) => ({ ...e, publishedAt: e.publishedAt && e.publishedAt > nowIso ? nowIso : e.publishedAt }));
  dated.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "")); // stable: undated keep feed order, last
  return dated.filter((e, i) => i < NEWEST || (lastOkAt !== null && e.publishedAt !== null && e.publishedAt > lastOkAt)).slice(0, PER_SOURCE);
}

export async function fetchAll(db: Database, sources: Source[], now: Date, get = guardedFetch): Promise<FetchReport> {
  const report: FetchReport = { fetched: 0, unchanged: 0, newItems: 0, failed: [], skipped: [] };
  const nowIso = now.toISOString();
  const recent = new Set(
    (db.query("select title from items where first_seen_at >= ?").all(new Date(now.getTime() - 2 * DAY).toISOString()) as { title: string }[]).map((r) => plainWords(r.title)),
  );
  const insert = db.query(
    "insert or ignore into items (id, url, source_url, source_name, title, teaser, text, kind, minutes, published_at, first_seen_at, transcript_url, audio_url) values (?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  const rest = new Map<string, number>(); // host -> ms until which it is left alone

  db.run("delete from sources where url not in (" + sources.map(() => "?").join(",") + ")", sources.map((s) => s.url)); // a removed source must not stay in the failed list
  const groups = new Map<string, Source[]>();
  for (const s of sources) {
    db.run("insert or ignore into sources (url, name) values (?, ?)", [s.url, s.label]);
    if (s.allowPrivate) allowedHosts.set(s.url, new URL(s.url).host);
    groups.set(hostOf(s.url), [...(groups.get(hostOf(s.url)) ?? []), s]);
  }

  const one = async (source: Source) => {
    const host = hostOf(source.url);
    const row = db.query("select name, etag, last_modified, last_ok_at, rest_until from sources where url = ?").get(source.url) as
      { name: string | null; etag: string | null; last_modified: string | null; last_ok_at: string | null; rest_until: string | null };
    const until = Math.max(rest.get(host) ?? 0, row.rest_until ? Date.parse(row.rest_until) : 0);
    if (until > now.getTime()) return void report.skipped.push({ url: source.url, reason: `resting until ${new Date(until).toISOString()} after the host answered 429 or 503` });
    const label = source.label ?? row.name ?? host;
    const fail = (reason: string) => {
      db.run("update sources set last_error = ? where url = ?", [reason, source.url]);
      report.failed.push({ name: label, url: source.url, reason });
    };
    const headers: Record<string, string> = {};
    if (row.etag) headers["if-none-match"] = row.etag;
    if (row.last_modified) headers["if-modified-since"] = row.last_modified;
    let res;
    try {
      res = await get(source.url, { headers, allowPrivate: source.allowPrivate, maxBytes: MAX_FEED });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      if (e instanceof NetError && e.kind === "blocked") report.skipped.push({ url: source.url, reason: why });
      else fail(why);
      return;
    }
    const channel = [200, 304, 429].includes(res.status) || !captionsOn() ? null : channelOf(source.url);
    let feed = channel ? await newVideos(channel, row.last_ok_at, get).catch(() => null) : null;
    if (!feed && (res.status === 429 || res.status === 503)) {
      const ms = Math.min(MAX_REST_MS, Math.max(MIN_REST_MS, retryAfterMs(res.headers.get("retry-after"), now)));
      const end = now.getTime() + ms;
      rest.set(host, end);
      db.run("update sources set rest_until = ? where url in (" + sources.filter((s) => hostOf(s.url) === host).map(() => "?").join(",") + ")", [new Date(end).toISOString(), ...sources.filter((s) => hostOf(s.url) === host).map((s) => s.url)]);
      report.skipped.push({ url: source.url, reason: `host answered ${res.status}; resting until ${new Date(end).toISOString()}` });
      return;
    }
    if (res.status === 304) {
      report.unchanged++;
      db.run("update sources set last_ok_at = ?, last_error = null where url = ?", [nowIso, source.url]);
      return;
    }
    if (!feed && res.status !== 200) return fail(`HTTP ${res.status}`);
    try {
      feed ??= parseFeed(decodeFeed(res.body, res.headers.get("content-type")), res.url);
    } catch (e) {
      db.run("update sources set etag = null, last_modified = null where url = ?", [source.url]);
      return fail(e instanceof Error ? e.message : String(e));
    }
    const name = source.label ?? (feed.name || host);
    let added = 0;
    for (const e of chooseEntries(feed.items, row.last_ok_at, now)) {
      if (new URL(e.url).host !== allowedHosts.get(source.url) && blockedHost(new URL(e.url).hostname)) {
        report.skipped.push({ url: e.url, reason: `item in ${label} points at a private or local address` });
        continue;
      }
      let id;
      try {
        id = itemId(e.url);
      } catch {
        continue;
      }
      const title = plainWords(e.title);
      if (recent.has(title) && !db.query("select 1 from items where id = ?").get(id)) continue;
      added += insert.run(id, e.url, source.url, name, e.title, e.teaser, e.text, e.kind, e.minutes, e.publishedAt, nowIso, e.transcriptUrl, e.audioUrl).changes;
      recent.add(title);
    }
    report.newItems += added;
    report.fetched++;
    db.run("update sources set name = ?, etag = ?, last_modified = ?, last_ok_at = ?, last_error = null where url = ?", [name, res.headers.get("etag"), res.headers.get("last-modified"), nowIso, source.url]);
  };

  await pool([...groups.values()], async (list) => {
    for (const s of list) await one(s);
  });
  return report;
}

const BOT_CHECK = /verify you are (a )?human|captcha|just a moment|enable javascript|access denied|checking your browser|are you a robot|unusual traffic/i;
const CUT_OFF = /(…|\[…\]|\[\.\.\.\]|read more\.?)\s*$/i;
const words = (s: string) => s.split(/\s+/).filter(Boolean);

const needsPage = (i: Item) => i.kind === "article" && (words(i.text).length < 200 || CUT_OFF.test(i.text) || BOT_CHECK.test(i.text));

type Node = { children: Iterable<Node> };
function deeperThan(max: number, root: Node): boolean {
  let level = [root];
  for (let depth = 0; level.length; depth++) {
    if (depth > max) return true;
    level = level.flatMap((e) => [...e.children]);
  }
  return false;
}

/** A page that is not a 200 with HTML, or is nested too deep to read, has no `article`. */
export async function readPage(url: string, allowPrivate: boolean) {
  const res = await guardedFetch(url, { maxBytes: 2 * 1024 * 1024, timeoutMs: 15_000, allowPrivate, headers: { accept: "text/html" } });
  const answer = { status: res.status, url: res.url, article: null };
  if (res.status !== 200 || !/html/i.test(res.headers.get("content-type") ?? "html")) return answer;
  const type = res.headers.get("content-type");
  const charset = /charset/i.test(type ?? "") ? type : /<meta[^>]+charset\s*=\s*["']?[\w.:-]+/i.exec(Buffer.from(res.body.subarray(0, 2048)).toString("latin1"))?.[0];
  const { document } = parseHTML(decodeFeed(res.body, charset));
  if (!document.documentElement || deeperThan(MAX_DEPTH, document.documentElement as unknown as Node)) return answer;
  // asked before Readability, which takes the page apart
  const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? null;
  const password = document.querySelector('input[type="password"]') !== null;
  const read = new Readability(document as never, { maxElemsToParse: MAX_ELEMENTS }).parse();
  return { ...answer, article: { title: read?.title ?? "", text: htmlToText(read?.textContent ?? ""), canonical, password } };
}

/** A short page that asks to prove you are a person. */
export const isBotCheck = (text: string) => BOT_CHECK.test(text.slice(0, 600)) && words(text).length < 400;

export async function fillTeasers(db: Database, items: Item[]): Promise<void> {
  const byHost = new Map<string, Item[]>();
  for (const i of items.filter(needsPage)) byHost.set(hostOf(i.url), [...(byHost.get(hostOf(i.url)) ?? []), i]);
  const update = db.query("update items set text = ?, teaser = ?, minutes = ? where id = ?");
  await pool([...byHost.values()], async (list) => {
    for (const item of list) {
      let page: string | null;
      try {
        const allow = new URL(item.url).host === allowedHosts.get(item.sourceUrl);
        page = (await readPage(item.url, allow)).article?.text ?? null; // a page that fails leaves the feed's own text
      } catch {
        continue;
      }
      if (!page || isBotCheck(page)) continue;
      const opening = words(plainWords(item.text.replace(CUT_OFF, ""))).slice(0, 8).join(" ");
      const ok = opening ? plainWords(page).includes(opening) && words(page).length > words(item.text).length : words(page).length >= 50;
      if (!ok) continue;
      item.text = page.slice(0, 20_000);
      item.teaser = clip(oneLine(page), 300);
      item.minutes = readingMinutes(words(page).length);
      update.run(item.text, item.teaser, item.minutes, item.id);
    }
  });
}
