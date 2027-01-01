import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { fetchAll, fillTeasers } from "../src/fetch.ts";
import type { Item } from "../src/types.ts";

type Entry = { title: string; path: string; date: string; body?: string };
const rss = (entries: Entry[]) =>
  `<rss version="2.0"><channel><title>Test Feed</title>${entries.map((e) => `<item><title>${e.title}</title><link>http://127.0.0.1:PORT${e.path}</link><pubDate>${new Date(e.date).toUTCString()}</pubDate><description>${e.body ?? ""}</description></item>`).join("")}</channel></rss>`;

let feeds: Record<string, { body: string; status?: number; etag?: string; retryAfter?: string }> = {};
let log: { path: string; inm: string | null }[] = [];
const words = (n: number, w = "lorem") => Array(n).fill(w).join(" ");
const page = (inner: string) => `<html><head><title>t</title></head><body><nav>menu</nav><article><h1>Story</h1>${inner}</article></body></html>`;
const pages: Record<string, string> = {
  "/deep": `<html><body>${"<div>".repeat(5000)}Brief. ${words(300, "deep")}${"</div>".repeat(5000)}</body></html>`,
  "/full": page(`<p>The garden wakes slowly in spring. ${words(260, "soil")}</p>`),
  "/gate": page(`<p>Just a moment... verify you are human. Enable JavaScript.</p>`),
  "/other": page(`<p>Something entirely different happened here. ${words(260, "other")}</p>`),
};
const srv: ReturnType<typeof Bun.serve> = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req): Response {
    const p = new URL(req.url).pathname;
    log.push({ path: p, inm: req.headers.get("if-none-match") });
    if (pages[p]) return new Response(pages[p], { headers: { "content-type": "text/html" } });
    const f = feeds[p];
    if (!f) return new Response("not found", { status: 404 });
    if (f.status === 429 || f.status === 503) return new Response("slow down", { status: f.status, headers: f.retryAfter ? { "retry-after": f.retryAfter } : {} });
    if (f.etag && req.headers.get("if-none-match") === f.etag) return new Response(null, { status: 304 });
    return new Response(f.body.replaceAll("PORT", String(srv.port)), { headers: { "content-type": "application/rss+xml", ...(f.etag ? { etag: f.etag } : {}) } });
  },
});
afterAll(() => srv.stop(true));

let db: Database;
beforeEach(() => {
  db = openDb(mkdtempSync(join(tmpdir(), "curio-fetch-")));
  feeds = {};
  log = [];
});
const src = (path: string, label: string | null = null) => ({ url: `http://127.0.0.1:${srv.port}${path}`, label, allowPrivate: true });
const day = (iso: string) => new Date(iso);
const count = () => (db.query("select count(*) n from items").get() as { n: number }).n;

describe("fetchAll", () => {
  test("first run stores items; second run is one conditional request that changes nothing", async () => {
    feeds["/a"] = { etag: '"e1"', body: rss([{ title: "One", path: "/one", date: "2026-12-29T08:00:00Z", body: "Short." }, { title: "Two", path: "/two?utm_source=x", date: "2026-12-28T08:00:00Z" }]) };
    const r1 = await fetchAll(db, [src("/a")], day("2026-12-30T06:30:00Z"));
    expect(r1).toMatchObject({ fetched: 1, unchanged: 0, newItems: 2, failed: [], skipped: [] });
    const rows = db.query("select title, source_name, kind, first_seen_at, published_at from items order by title").all();
    expect(rows).toEqual([
      { title: "One", source_name: "Test Feed", kind: "article", first_seen_at: "2026-12-30T06:30:00.000Z", published_at: "2026-12-29T08:00:00.000Z" },
      { title: "Two", source_name: "Test Feed", kind: "article", first_seen_at: "2026-12-30T06:30:00.000Z", published_at: "2026-12-28T08:00:00.000Z" },
    ]);
    log = [];
    const r2 = await fetchAll(db, [src("/a")], day("2026-12-30T12:30:00Z"));
    expect(r2).toMatchObject({ fetched: 0, unchanged: 1, newItems: 0 });
    expect(log).toEqual([{ path: "/a", inm: '"e1"' }]);
    expect(count()).toBe(2);
  });

  test("a label wins over the feed's title", async () => {
    feeds["/a"] = { body: rss([{ title: "One", path: "/one", date: "2026-12-29T08:00:00Z" }]) };
    await fetchAll(db, [src("/a", "My label")], day("2026-12-30T06:30:00Z"));
    expect(db.query("select source_name s from items").get()).toEqual({ s: "My label" });
  });

  test("429 rests the whole host for the longer of 30 minutes and Retry-After, and is not a failure", async () => {
    feeds["/a"] = { status: 429, body: "", retryAfter: "7200" };
    feeds["/b"] = { body: rss([{ title: "B", path: "/b1", date: "2026-12-29T08:00:00Z" }]) };
    const t0 = day("2026-12-30T06:30:00Z");
    const r1 = await fetchAll(db, [src("/a"), src("/b")], t0);
    expect(r1.failed).toEqual([]);
    expect(r1.skipped).toHaveLength(2);
    expect(log.map((l) => l.path)).toEqual(["/a"]); // /b was not even asked
    log = [];
    const r2 = await fetchAll(db, [src("/a"), src("/b")], day("2026-12-30T08:00:00Z")); // 90 min later, still resting
    expect(r2.skipped).toHaveLength(2);
    expect(log).toEqual([]);
    const r3 = await fetchAll(db, [src("/b")], day("2026-12-30T08:31:00Z"));
    expect(r3.newItems).toBe(1);
  });

  test("503 without Retry-After rests 30 minutes", async () => {
    feeds["/a"] = { status: 503, body: "" };
    await fetchAll(db, [src("/a")], day("2026-12-30T06:30:00Z"));
    feeds["/a"] = { body: rss([{ title: "A", path: "/a1", date: "2026-12-30T05:00:00Z" }]) };
    expect((await fetchAll(db, [src("/a")], day("2026-12-30T06:59:00Z"))).skipped).toHaveLength(1);
    expect((await fetchAll(db, [src("/a")], day("2026-12-30T07:01:00Z"))).newItems).toBe(1);
  });

  test("failures say what happened; a page that is not a feed drops its validators", async () => {
    feeds["/page"] = { etag: '"p"', body: "<html><body>hi</body></html>" };
    const r = await fetchAll(db, [src("/page"), src("/missing"), { url: "http://127.0.0.1:1/x", label: null, allowPrivate: true }], day("2026-12-30T06:30:00Z"));
    const reasons = r.failed.map((f) => f.reason).join("\n");
    expect(r.failed).toHaveLength(3);
    for (const said of ["ECONNREFUSED", "HTTP 404", "not a feed"]) expect(reasons).toContain(said);
    expect(db.query("select etag from sources where url = ?").get(src("/page").url)).toEqual({ etag: null });
  });

  test("a private source without allow is skipped, not failed", async () => {
    const r = await fetchAll(db, [{ ...src("/a"), allowPrivate: false }], day("2026-12-30T06:30:00Z"));
    expect(r.failed).toEqual([]);
    expect(r.skipped[0]!.reason).toMatch(/port|private/);
    expect(log).toEqual([]);
  });

  test("late polls: the newest 10, plus everything since the last good fetch, up to 50", async () => {
    const make = (n: number, from: string) => Array.from({ length: n }, (_, i) => ({ title: `Post ${from} ${i}`, path: `/${from}/${i}`, date: new Date(day(from).getTime() - i * 3_600_000).toISOString() }));
    feeds["/a"] = { body: rss(make(30, "2026-12-20T12:00:00Z")) };
    expect((await fetchAll(db, [src("/a")], day("2026-12-20T13:00:00Z"))).newItems).toBe(10);
    feeds["/a"] = { body: rss([...make(25, "2026-12-30T12:00:00Z"), ...make(30, "2026-12-20T12:00:00Z")]) };
    const r = await fetchAll(db, [src("/a")], day("2026-12-30T13:00:00Z"));
    expect(r.newItems).toBe(25); // the 25 new ones; the old 20 never seen stay unseen
    expect(count()).toBe(35);
  });

  test("the same title twice within 48 hours collapses; future dates are clamped", async () => {
    feeds["/a"] = { body: rss([{ title: "Same  Title!", path: "/x", date: "2026-12-29T08:00:00Z" }, { title: "same title", path: "/y", date: "2027-06-01T00:00:00Z" }, { title: "Other", path: "/z", date: "2027-06-01T00:00:00Z" }]) };
    const r = await fetchAll(db, [src("/a")], day("2026-12-30T06:30:00Z"));
    expect(r.newItems).toBe(2);
    expect(db.query("select max(published_at) m from items").get()).toEqual({ m: "2026-12-30T06:30:00.000Z" });
  });
});

describe("fillTeasers", () => {
  const items = async (entries: Entry[]): Promise<Item[]> => {
    feeds["/a"] = { body: rss(entries) };
    await fetchAll(db, [src("/a")], day("2026-12-30T06:30:00Z"));
    return (db.query("select id, url, source_url as sourceUrl, source_name as sourceName, title, teaser, text, kind, minutes, published_at as publishedAt, first_seen_at as firstSeenAt from items order by title").all() as Item[]);
  };

  test("a short or cut-off feed text is replaced by the page, only when the page has the feed's opening", async () => {
    const list = await items([
      { title: "A full", path: "/full", date: "2026-12-29T08:00:00Z", body: "The garden wakes slowly in spring. Read more" },
      { title: "B gate", path: "/gate", date: "2026-12-29T08:00:00Z", body: "A teaser about gates." },
      { title: "C other", path: "/other", date: "2026-12-29T08:00:00Z", body: "A teaser that the page never says." },
      { title: "D body-less", path: "/full?d=1", date: "2026-12-29T07:00:00Z" },
    ]);
    await fillTeasers(db, list);
    const [a, b, c, d] = list;
    expect(a!.text).toContain("soil soil");
    expect(a!.teaser.endsWith("…")).toBe(true);
    expect(db.query("select text from items where id = ?").get(a!.id)).toEqual({ text: a!.text });
    expect(b!.text).toBe("A teaser about gates.");
    expect(c!.text).toBe("A teaser that the page never says.");
    expect(d!.text).toContain("The garden wakes");
  });

  test("a page nested to keep a run busy for minutes is not read", async () => {
    const list = await items([{ title: "Deep", path: "/deep", date: "2026-12-29T08:00:00Z", body: "Brief." }]);
    const start = performance.now();
    await fillTeasers(db, list);
    expect(log.some((l) => l.path === "/deep")).toBe(true);
    expect(list[0]!.text).toBe("Brief.");
    expect(performance.now() - start).toBeLessThan(3000);
  });

  test("a long feed body is left alone and the page is not fetched", async () => {
    const list = await items([{ title: "Long", path: "/full", date: "2026-12-29T08:00:00Z", body: words(250, "already") }]);
    log = [];
    await fillTeasers(db, list);
    expect(log).toEqual([]);
  });

  test("episodes and videos never fetch a page; a page that errors keeps the feed text", async () => {
    const list = await items([{ title: "Gone", path: "/nowhere", date: "2026-12-29T08:00:00Z", body: "Brief." }]);
    await fillTeasers(db, list);
    expect(list[0]!.text).toBe("Brief.");
    expect(log.some((l) => l.path === "/nowhere")).toBe(true);
    const ep = { ...list[0]!, kind: "episode" as const };
    log = [];
    await fillTeasers(db, [ep]);
    expect(log).toEqual([]);
  });
});
