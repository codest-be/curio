import { afterAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { openDb } from "../src/db";
import { freeze } from "../src/edition";
import { script } from "../src/render/assets";
import { renderPages } from "../src/render/pages";
import { setHeard } from "../src/progress";
import { savedItems, setSaved } from "../src/saved";
import { servePages } from "../src/share";
import { exampleEdition } from "./render-example";

const edition = exampleEdition("2026-12-30");
const pages = renderPages([edition]);
const of = (kind: string) => edition.picks.find((p) => p.item.kind === kind)!.item;

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "curio-saved-"));
  const db = openDb(dir);
  for (const { item: i } of edition.picks)
    db.run("insert into items (id, url, source_url, source_name, title, teaser, text, kind, minutes, first_seen_at) values (?,?,?,?,?,?,?,?,?,?)", [i.id, i.url, i.sourceUrl, i.sourceName, i.title, i.teaser, i.text, i.kind, i.minutes, i.firstSeenAt]);
  freeze(db, edition.date, edition.picks.map((p) => ({ item: p.item, score: 1, rule: null, outcome: "picked" as const })), new Date(edition.builtAt));
  db.close();
  return dir;
}

const dir = workspace();
const server = servePages(dir, 0);
afterAll(() => void server.stop(true));
const api = (path = "", init?: RequestInit) => fetch(new URL(`/api/saved${path}`, server.url), init);
const listed = async () => ((await (await api()).json()) as { id: string }[]).map((s) => s.id);

/** One browser. `answer` is what the page's server says; without it the page was opened from disk. */
function browser(answer?: (path: string, init: RequestInit) => Promise<Response>) {
  const store = new Map<string, string>();
  const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const alerts: string[] = [];
  const open = async (html: string) => {
    const { document, Event } = parseHTML(html);
    const settle = () => Bun.sleep(40);
    const fetcher = (path: URL | string, init: RequestInit) => answer!(String(path).replace(/^.*\/api\/(saved)?/, ""), init);
    new Function("document", "location", "localStorage", "fetch", "addEventListener", "alert", "Event", script)(document, new URL(answer ? "http://curio.test/saved/index.html" : "file:///curio/site/saved/index.html"), localStorage, fetcher, () => {}, (m: string) => alerts.push(m), Event);
    await settle();
    const all = (selector: string): any[] => [...document.querySelectorAll(selector)];
    return {
      document, all,
      titles: (kind: string) => all(`[data-kind="${kind}"] h3 a`).map((a) => a.textContent),
      pressed: () => all('button[aria-pressed="true"]').length,
      click: async (el: any) => { const e = new Event("click", { bubbles: true, cancelable: true }); el.dispatchEvent(e); await settle(); return e; },
    };
  };
  return { open, store, alerts };
}
const buttonFor = (page: { all: (s: string) => any[] }, id: string) => page.all("button[data-save]").find((b) => JSON.parse(b.dataset.save).id === id);
const real = (path: string, init: RequestInit) => api(path, init);

test("what the phone saves, the laptop shows, and the laptop can take it off again", async () => {
  const phone = browser(real);
  const laptop = browser(real);
  const today = await phone.open(pages["index.html"]!);
  expect(today.all("button[data-save]")).toHaveLength(edition.picks.length);
  for (const kind of ["article", "episode", "video"]) expect((await today.click(buttonFor(today, of(kind).id))).defaultPrevented).toBe(true); // or the row would open too
  expect(today.pressed()).toBe(3);
  expect(phone.store.size).toBe(0);

  expect((await laptop.open(pages["2026-12-30/index.html"]!)).pressed()).toBe(3);
  const saved = await laptop.open(pages["saved/index.html"]!);
  for (const kind of ["article", "episode", "video"]) expect(saved.titles(kind)).toEqual([of(kind).title]);
  expect(saved.all('[data-kind="article"] h3 a, [data-kind="episode"] h3 a').map((a) => a.getAttribute("href"))).toEqual([of("article").url, `../item/${of("episode").id}.html`]);
  expect(saved.all('[data-kind="article"] h3 a, [data-kind="episode"] h3 a').map((a) => a.target)).toEqual(["_blank", ""]); // only the publisher's page opens in a new tab
  expect(saved.document.getElementById("saved-where")!.textContent).toContain("all your devices");
  expect(saved.all('[data-at="day"]')[0].getAttribute("href")).toBe("../2026-12-30/index.html");
  await saved.click(saved.all('[data-kind="video"] button')[0]);
  expect(saved.titles("video")).toHaveLength(1); // still there to undo

  const later = await phone.open(pages["saved/index.html"]!);
  expect(later.titles("video")).toEqual([]);
  expect(later.titles("episode")).toHaveLength(1);
  for (const id of await listed()) await api(`/${id}`, { method: "DELETE" });
});

test("a page from disk, or from a server that only has files, keeps the list in the browser", async () => {
  for (const b of [browser(), browser(async () => new Response(null, { status: 404 }))]) {
    const today = await b.open(pages["index.html"]!);
    await today.click(buttonFor(today, of("episode").id));
    const saved = await b.open(pages["saved/index.html"]!);
    expect(saved.titles("episode")).toEqual([of("episode").title]);
    expect(saved.document.getElementById("saved-where")!.textContent).toContain("in this browser");
    await saved.click(saved.all("section button")[0]);
    const empty = await b.open(pages["saved/index.html"]!);
    expect(empty.titles("episode")).toEqual([]);
    expect(empty.document.getElementById("saved-none")!.hidden).toBe(false);
  }
  expect(await listed()).toEqual([]);
});

test("when Curio does not answer, nothing looks saved, nothing looks empty, and nothing is kept aside", async () => {
  let up = false;
  const b = browser((path, init) => (up ? real(path, init) : Promise.reject(new Error("offline"))));
  const today = await b.open(pages["index.html"]!);
  await today.click(buttonFor(today, of("article").id));
  expect(today.pressed()).toBe(0);
  expect(b.alerts).toHaveLength(1);
  expect(b.store.size).toBe(0);
  const saved = await b.open(pages["saved/index.html"]!);
  expect(saved.document.getElementById("saved-failed")!.hidden).toBe(false);
  expect(saved.document.getElementById("saved-none")!.hidden).toBe(true);
  up = true;
  await today.click(buttonFor(today, of("article").id)); // the same page works once Curio is back
  expect(today.pressed()).toBe(1);
  expect(await listed()).toEqual([of("article").id]);
  await api(`/${of("article").id}`, { method: "DELETE" });
});

test("an answer that is not a list is said, not shown as an empty list", async () => {
  const b = browser(async () => new Response(JSON.stringify({ a: 1 })));
  const saved = await b.open(pages["saved/index.html"]!);
  expect(saved.document.getElementById("saved-failed")!.hidden).toBe(false);
  expect(saved.document.getElementById("saved-none")!.hidden).toBe(true);
});

test("the server takes only an id it knows, and saying a thing twice changes nothing", async () => {
  const id = of("article").id;
  for (const _ of [1, 2]) expect((await api(`/${id}`, { method: "PUT" })).status).toBe(204);
  expect(await listed()).toEqual([id]);
  for (const _ of [1, 2]) expect((await api(`/${id}`, { method: "DELETE" })).status).toBe(204);
  expect(await listed()).toEqual([]);
  expect((await api("/nope", { method: "PUT", body: JSON.stringify({ url: "https://evil.example" }) })).status).toBe(404);
  expect((await api("")).headers.get("cache-control")).toBe("no-store");
});

test("another website cannot change the list: what it may send is refused, and it never gets leave to send more", async () => {
  const origin = { origin: "https://evil.example" };
  expect((await api(`/${of("article").id}`, { method: "POST", headers: origin })).status).toBe(405);
  expect((await api(`/${of("article").id}`, { headers: origin })).status).toBe(405);
  const asked = await api(`/${of("article").id}`, { method: "OPTIONS", headers: { ...origin, "access-control-request-method": "PUT" } });
  expect(asked.status).toBe(405);
  expect([...asked.headers.keys()].filter((k) => k.startsWith("access-control"))).toEqual([]);
  expect((await api("", { headers: origin })).headers.get("access-control-allow-origin")).toBeNull();
  expect(await listed()).toEqual([]);
});

test("a tap waits for a morning run that is writing, instead of failing", async () => {
  const writer = Bun.spawn([process.execPath, "-e", `const { Database } = require("bun:sqlite"); const db = new Database(process.argv[1]); db.run("begin immediate"); console.log("writing"); Bun.sleepSync(400); db.run("commit")`, join(dir, ".curio", "db.sqlite")], { stdout: "pipe" });
  await writer.stdout.getReader().read();
  const started = Date.now();
  expect((await api(`/${of("video").id}`, { method: "PUT" })).status).toBe(204);
  expect(Date.now() - started).toBeGreaterThan(200);
  await writer.exited;
  await api(`/${of("video").id}`, { method: "DELETE" });
});

test("a broken database is an error, not a server without a list", async () => {
  const broken = mkdtempSync(join(tmpdir(), "curio-broken-"));
  await Bun.write(join(broken, ".curio", "db.sqlite"), "this is no database, only words that are long enough to be read as one".repeat(20));
  const s = servePages(broken, 0);
  expect((await fetch(new URL("/api/saved", s.url))).status).toBe(500);
  s.stop(true);
});

test("a saved item outlives a new pick of the day, without a day to go back to", () => {
  const db = openDb(workspace());
  setSaved(db, of("article").id, true, new Date("2026-12-30T08:00:00Z"));
  setSaved(db, of("video").id, true, new Date("2026-12-30T09:00:00Z"));
  freeze(db, edition.date, [], new Date("2026-12-30T10:00:00Z"), true);
  expect(savedItems(db).map((s) => [s.kind, s.date])).toEqual([["video", null], ["article", null]]); // newest first
  db.close();
});

test("a hostile title is shown as text, and a link that is no web address is not listed", async () => {
  const bad = `<script>alert(1)</script>"><img src=x onerror=alert(2)>`;
  const item = { id: "x", title: bad, source: bad, kind: "article", minutes: null, date: "../../etc", url: `https://example.org/x"onmouseover="alert(5)` };
  const b = browser(async () => Response.json([item, { ...item, id: "y", url: "javascript:alert(4)" }]));
  const { document, titles } = await b.open(pages["saved/index.html"]!);
  expect(titles("article")).toEqual([bad]);
  expect(document.querySelectorAll("li img, li script, li [onmouseover]")).toHaveLength(0);
  expect(document.querySelector('[data-at="day"]')!.getAttribute("href")).toBe("../..%2F..%2Fetc/index.html");
});

test("a saved episode that was never picked plays here, with the publisher as its page", async () => {
  const home = workspace();
  const db = openDb(home);
  db.run("update items set audio_url = 'http://sound.example/a.mp3' where id = ?", [of("episode").id]);
  freeze(db, edition.date, [], new Date("2026-12-30T10:00:00Z"), true);
  setSaved(db, of("episode").id, true, new Date("2026-12-30T11:00:00Z"));
  const list = savedItems(db);
  db.close();
  const { all } = await browser(async () => Response.json(list)).open(pages["saved/index.html"]!);
  expect(JSON.parse(all('[data-kind="episode"] h3 a')[0].dataset.listen)).toMatchObject({ id: of("episode").id, sound: "https://sound.example/a.mp3", page: of("episode").url });
});

test("History shows what was played, the latest first, and what is not finished on top", async () => {
  const home = workspace();
  const db = openDb(home);
  db.run("update items set audio_url = 'https://sound.example/a.mp3' where id = ?", [of("episode").id]);
  const at = (hour: number) => new Date(Date.UTC(2026, 11, 30, hour));
  setHeard(db, of("video").id, 60, at(8));
  setHeard(db, of("episode").id, 754, at(9));
  const s = servePages(home, 0);
  const b = browser((path) => fetch(new URL(path === "history" ? "/api/history" : `/api/saved${path}`, s.url)));
  const open = () => b.open(pages["history/index.html"]!);
  const first = await open();
  expect([first.titles("unfinished"), first.titles("episode"), first.titles("video")]).toEqual([[of("episode").title, of("video").title], [], []]);
  const [episode, video] = first.all("h3 a");
  expect(JSON.parse(episode.dataset.listen)).toEqual({ id: of("episode").id, title: of("episode").title, source: of("episode").sourceName, sound: "https://sound.example/a.mp3", minutes: of("episode").minutes }); // one tap goes on with it
  expect(video.getAttribute("href")).toBe(`../item/${of("video").id}.html`);

  setHeard(db, of("video").id, "done", at(10));
  setHeard(db, of("episode").id, "done", at(11));
  db.close();
  const later = await open();
  expect([later.titles("unfinished"), later.titles("episode"), later.titles("video")]).toEqual([[], [of("episode").title], [of("video").title]]);
  expect(later.all('[data-kind="episode"] h3 a')[0].dataset.listen).toBeUndefined(); // it opens its page, and does not start over
  for (const method of ["PUT", "DELETE", "POST"]) expect((await fetch(new URL("/api/history", s.url), { method })).status).toBe(405);
  s.stop(true);
});

test("History says when nothing was played, and when it did not load", async () => {
  const shows = async (answer?: (path: string) => Promise<Response>) => {
    const { document } = await browser(answer).open(pages["history/index.html"]!);
    return ["saved-none", "saved-failed"].map((id) => !document.getElementById(id)!.hidden);
  };
  expect(await shows()).toEqual([true, false]);
  expect(await shows(async () => Response.json([]))).toEqual([true, false]);
  expect(await shows(async (path) => (path === "history" ? new Response(null, { status: 500 }) : Response.json([])))).toEqual([false, true]);
});
