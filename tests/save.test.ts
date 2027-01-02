import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { freeze, loadEdition, localDate } from "../src/edition.ts";
import { explain } from "../src/explain.ts";
import { fetchAll } from "../src/fetch.ts";
import { candidates, rank } from "../src/rank.ts";
import { save } from "../src/save.ts";
import { savedItems } from "../src/saved.ts";
import { readRules, readSources } from "../src/workspace.ts";

const words = (first: string) => `${first} comes in with the tide and the boats follow it home. `.repeat(20);
const html = (title: string, body: string, head = "") => `<html><head><title>${title}</title>${head}</head><body><article><h1>${title}</h1><p>${body}</p></article></body></html>`;
const linked = '<link rel="alternate" type="application/rss+xml" href="/feed">';
const post = (title: string, head = "") => html(title, words(title), linked + head);
const rss = (posts: [string, string][]) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Harbour</title>${posts.map(([title, path], i) => `<item><title>${title}</title><link>${base}${path}</link><pubDate>${new Date(Date.now() - (i + 1) * 36e5).toUTCString()}</pubDate><description>${words(title)}</description></item>`).join("")}</channel></rss>`;

const LISTED: [string, string][] = [["Low water", "/blog/low-water"], ["High water", "/blog/high-water"], ["The lamp", "/blog/lamp?source=rss"]];
const server: ReturnType<typeof Bun.serve> = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req): Response {
    const { pathname } = new URL(req.url);
    const page = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html" } });
    if (pathname === "/feed") return new Response(rss(LISTED), { headers: { "content-type": "application/rss+xml" } });
    if (pathname === "/blog/low-water") return page(post("Low water"));
    if (pathname === "/blog/high-water") return page(post("High water"));
    if (pathname === "/old/low-water") return Response.redirect(`${base}/blog/low-water`, 301);
    if (pathname === "/amp/high-water") return page(post("High water", `<link rel="canonical" href="/blog/high-water">`));
    if (pathname === "/blog/lamp") return page(post("The lamp"));
    if (pathname === "/blog") return page(html("All posts", words("A list"), linked));
    if (pathname === "/lone/post") return page(html("On its own", words("Nobody")));
    if (pathname === "/robot") return page(html("Just a moment", "Verify you are a human to go on.", linked));
    if (pathname === "/members") return page(html("Sign in", `${words("Members")}<input type="password">`, linked));
    if (pathname === "/stub") return page(html("Nothing", "Too short.", linked));
    if (pathname === "/paper.pdf") return new Response("%PDF", { headers: { "content-type": "application/pdf" } });
    return page("no", 404);
  },
});
const base = `http://127.0.0.1:${server.port}`;
afterAll(() => void server.stop(true));

// no feed is linked or at a usual path under another origin
const lone = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (new URL(req.url).pathname === "/post" ? new Response(html("On its own", words("Nobody")), { headers: { "content-type": "text/html" } }) : new Response("no", { status: 404 })) });
afterAll(() => void lone.stop(true));

function workspace(sources = "") {
  const dir = mkdtempSync(join(tmpdir(), "curio-save-"));
  writeFileSync(join(dir, "sources.txt"), `allow host: 127.0.0.1\n${sources}`);
  writeFileSync(join(dir, "rules.txt"), "cap: 10\n");
  return dir;
}
const put = (ws: string, path: string) => save(ws, base + path, new Date(), true);
const text = (ws: string) => readFileSync(join(ws, "sources.txt"), "utf8");
function using<T>(ws: string, work: (db: ReturnType<typeof openDb>) => T): T {
  const db = openDb(ws);
  try {
    return work(db);
  } finally {
    db.close();
  }
}
const saved = (ws: string) => using(ws, (db) => savedItems(db).map((s) => s.title));
const count = (ws: string) => using(ws, (db) => (db.query("select count(*) as n from items").get() as { n: number }).n);
const morning = async (ws: string) => {
  const db = openDb(ws);
  try {
    await fetchAll(db, readSources(ws), new Date());
    const current = new Set(readSources(ws).map((s) => s.url));
    return candidates(db, new Date(), current).map((i) => i.title).sort();
  } finally {
    db.close();
  }
};

test("a new blog: the article is saved and its feed is added", async () => {
  const ws = workspace();
  expect(await put(ws, "/blog/low-water")).toEqual([
    "Saved under To read: Low water (Harbour, 2 min)",
    `${base}/blog/low-water`,
    `Added to sources.txt: ${base}/feed # Harbour`,
  ]);
  expect(text(ws)).toEndWith(`${base}/feed # Harbour\n`);
  expect(saved(ws)).toEqual(["Low water"]);
});

test("the same address twice changes nothing", async () => {
  const ws = workspace();
  await put(ws, "/blog/low-water");
  const [before, items] = [text(ws), count(ws)];
  expect(await put(ws, "/blog/low-water")).toEqual([
    "Already saved under To read: Low water (Harbour, 2 min)",
    `${base}/blog/low-water`,
    `Already followed: ${base}/feed. sources.txt is unchanged.`,
  ]);
  expect([text(ws), count(ws), saved(ws)]).toEqual([before, items, ["Low water"]]);
});

test("a blog that is followed already gets no second line", async () => {
  const ws = workspace(`${base}/feed/ # Mine\n`);
  const before = text(ws);
  const said = await put(ws, "/blog/low-water");
  expect(said[0]).toContain("(Mine, 2 min)");
  expect(said[2]).toStartWith("Already followed:");
  expect(text(ws)).toBe(before);
});

test("no feed: the article is saved and said to be unfollowed", async () => {
  const ws = workspace();
  const said = await save(ws, `http://127.0.0.1:${lone.port}/post`, new Date(), true);
  expect(said[0]).toStartWith("Saved under To read: On its own (127.0.0.1");
  expect(said[2]).toBe("No feed found, so this blog could not be followed. sources.txt is unchanged.");
  expect(text(ws)).toBe("allow host: 127.0.0.1\n");
  expect(saved(ws)).toEqual(["On its own"]);
  expect((await save(ws, `http://127.0.0.1:${lone.port}/post`, new Date(), true))[0]).toStartWith("Already saved");
});

test.each([
  ["/robot", "check for robots"],
  ["/members", "login wall"],
  ["/stub", "No article found"],
  ["/paper.pdf", "not a web page"],
  ["/gone", "HTTP 404"],
  ["/blog", "list of posts"],
  ["/", "front page"],
])("%s is refused and nothing changes", async (path, why) => {
  const ws = workspace();
  await expect(put(ws, path)).rejects.toThrow(why);
  expect([saved(ws), count(ws), text(ws)]).toEqual([[], 0, "allow host: 127.0.0.1\n"]);
});

test.each([
  ["the same address", "/blog/low-water"],
  ["a redirect", "/old/low-water"],
  ["a page that names another address", "/amp/high-water"],
  ["a feed that links it differently", "/blog/lamp"],
])("the article does not arrive again or get picked: %s", async (_, path) => {
  const ws = workspace();
  const [first] = await put(ws, path);
  const title = /To read: (.+) \(/.exec(first!)![1]!;
  const picked = await morning(ws);
  expect(picked).toEqual(LISTED.map(([t]) => t).filter((t) => t !== title).sort());
  expect(count(ws)).toBe(LISTED.length);
  expect(saved(ws)).toEqual([title]);
});

test("an article the feed brought already: saved, out of the picks, and explain says why", async () => {
  const ws = workspace(`${base}/feed\n`);
  expect(await morning(ws)).toHaveLength(3);
  expect((await put(ws, "/old/low-water"))[2]).toStartWith("Already followed:");
  expect(count(ws)).toBe(3);
  expect(await morning(ws)).toEqual(["High water", "The lamp"]);
  const why = using(ws, (db) => explain(db, readRules(ws), "low water", new Date()));
  expect(why.matches.map((m) => [m.item.title, m.outcome])).toEqual([["Low water", "saved by you"]]);
});

test("saving a pick of today leaves it on the page when it is picked again", async () => {
  const ws = workspace(`${base}/feed\n`);
  await morning(ws);
  using(ws, (db) => freeze(db, localDate(new Date()), rank(candidates(db, new Date()), readRules(ws), new Date()), new Date()));
  const titles = () => using(ws, (db) => loadEdition(db, localDate(new Date()))!.picks.map((p) => p.item.title));
  expect(titles()).toContain("Low water");
  await put(ws, "/blog/low-water");
  expect(using(ws, (db) => candidates(db, new Date(), undefined, true).map((i) => i.title))).toContain("Low water");
});

// a blog that is followed under one address while its pages name another; every feed has the same title on purpose
const twice = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req): Response {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith("/post/")) return new Response(html("Slack water", words("Slack water"), `<link rel="alternate" type="application/rss+xml" href="${decodeURIComponent(pathname.slice(6))}">`), { headers: { "content-type": "text/html" } });
    return new Response(rss([]), { headers: { "content-type": "application/rss+xml" } });
  },
});
afterAll(() => void twice.stop(true));
const named = async (followed: string, linked: string, storedName?: string) => {
  const site = `http://127.0.0.1:${twice.port}`;
  const ws = workspace(`${site}${followed} # My words\n`);
  if (storedName) using(ws, (db) => db.run("insert into sources (url, name) values (?, ?)", [site + followed, storedName]));
  const said = await save(ws, `${site}/post/${encodeURIComponent(linked)}`, new Date(), true);
  return said[2]!.split(":")[0];
};

test.each([
  ["/feed", "/feed.xml"],
  ["/blog/rss.xml", "/blog/atom.xml"],
  ["/feed/atom", "/feed/"],
])("followed as %s, the page names %s: no second line", async (followed, linked) => {
  expect(await named(followed, linked)).toBe("Already followed");
});

test("followed under a file of its own name in the same folder: the stored feed name settles it", async () => {
  expect(await named("/posts.atom", "/feed.xml", "Harbour")).toBe("Already followed");
});

test.each([
  ["/feed?sectionId=1", "/feed"],
  ["/feed", "/feed?tag=1"],
  ["/tag/x/rss", "/rss"],
  ["/aspire/feed/", "/feed/"],
  ["/show-a", "/show-b"],
  ["/show-a/rss", "/show-b/rss"],
])("followed %s is not %s", async (followed, linked) => {
  expect(await named(followed, linked, followed.startsWith("/show") ? "Another show" : "Harbour")).toBe("Added to sources.txt");
});
