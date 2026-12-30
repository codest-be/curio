import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { parseFeed } from "../src/feed.ts";
import { fetchAll } from "../src/fetch.ts";
import { main } from "../src/cli.ts";
import { transcriptText } from "../src/transcript.ts";

const rss = (items: string, link = "") => `<rss version="2.0"><channel><title>Show</title>${link}${items}</channel></rss>`;
const item = (title: string, more = "") => `<item><title>${title}</title>${more}</item>`;
const parse = (xml: string) => parseFeed(xml, "https://show.example/feed").items;

test("a database from an earlier version gets the new columns and keeps its items", () => {
  const dir = mkdtempSync(join(tmpdir(), "curio-old-"));
  mkdirSync(join(dir, ".curio"));
  const old = new Database(join(dir, ".curio", "db.sqlite"));
  old.run("create table items (id text primary key, url text not null, source_url text not null, source_name text not null, title text not null, teaser text not null, text text not null, kind text not null, minutes integer, published_at text, first_seen_at text not null)");
  old.run("insert into items values ('a','u','s','S','T','','','episode',null,null,'2026-12-01')");
  old.close();
  for (const _ of [1, 2]) openDb(dir).close();
  expect(openDb(dir).query("select id, transcript, transcript_url, audio_url from items").get()).toEqual({ id: "a", transcript: null, transcript_url: null, audio_url: null });
});

test("episodes that all link to the show's page keep their own address", () => {
  const episode = (n: number) => item(`Ep ${n}`, `<link>https://show.example/</link><guid>id-${n}</guid><enclosure url="https://cdn.example/${n}.mp3" type="audio/mpeg"/>`);
  expect(parse(rss(episode(1) + episode(2), "<link>https://show.example/</link>")).map((e) => e.url)).toEqual(["https://cdn.example/1.mp3", "https://cdn.example/2.mp3"]);
  expect(parse(rss(item("Only", "<link>https://show.example/</link>"), "<link>https://show.example/</link>"))[0]!.url).toBe("https://show.example/");
});

test("a long feed with the oldest first still gives the newest items", () => {
  const items = Array.from({ length: 250 }, (_, i) => item(`Ep ${i}`, `<link>https://show.example/${i}</link><pubDate>${new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toUTCString()}</pubDate>`)).join("");
  const got = parse(rss(items));
  expect([got.length, got[0]!.title]).toEqual([200, "Ep 249"]);
});

test("a title keeps its angle brackets and loses its markup", () => {
  const title = (t: string) => parse(rss(item(t, "<link>https://show.example/1</link>")))[0]!.title;
  expect(title("Why Vec&lt;T&gt; is fine")).toBe("Why Vec<T> is fine");
  expect(title("a &lt; b and c &gt; d")).toBe("a < b and c > d");
  expect(title("<![CDATA[One<br>Two]]>")).toBe("One Two");
  expect(parse(`<feed><entry><title type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">Use <code>it</code> now</div></title><link href="https://a.example/1"/></entry></feed>`)[0]!.title).toBe("Use it now");
  expect(title("The &lt;em class=&quot;x&quot;&gt;big&lt;/em&gt; one")).toBe("The big one");
});

test("unclosed xhtml does not slow the reader down, closed xhtml keeps its order", () => {
  const began = Date.now();
  const entry = '<entry><title>T</title><link href="https://a.example/1"/><content type="xhtml"><div>one <b>two</b> three</div></content></entry>';
  expect(parse(`<feed>${entry}</feed>`)[0]!.text).toBe("one two three");
  try {
    parse(`<feed>${'<content type="xhtml">'.repeat(100_000)}`);
  } catch {}
  expect(Date.now() - began).toBeLessThan(5000);
});

test("a plain transcript may start with a bracket", () => {
  expect(transcriptText("[Music] Welcome to the show")).toBe("[Music] Welcome to the show");
  expect(transcriptText('{"segments":[{"body":"Hello"}]}')).toBe("Hello");
});

test("an item that points into the local network is named and not stored", async () => {
  const srv = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(rss(item("Router", "<link>http://192.168.0.1/admin</link>") + item("Fine", "<link>https://show.example/1</link>"))) });
  const db = openDb(mkdtempSync(join(tmpdir(), "curio-private-")));
  const report = await fetchAll(db, [{ url: `http://127.0.0.1:${srv.port}/feed`, label: null, allowPrivate: true }], new Date());
  srv.stop(true);
  expect(report.skipped.map((s) => s.url)).toEqual(["http://192.168.0.1/admin"]);
  expect(db.query("select title from items").all()).toEqual([{ title: "Fine" }]);
});

test("a lock from before the last start of the machine is not respected", async () => {
  const dir = mkdtempSync(join(tmpdir(), "curio-lock-"));
  mkdirSync(join(dir, ".curio"));
  writeFileSync(join(dir, "rules.txt"), "");
  writeFileSync(join(dir, "sources.txt"), "http://127.0.0.1:9/feed\n");
  const lock = join(dir, ".curio", "up.lock");
  writeFileSync(lock, String(process.pid));
  expect(await main(["up", "--dir", dir])).toBe(3);
  const before = Date.now() / 1000 - uptime() - 3600;
  utimesSync(lock, before, before);
  expect(await main(["up", "--dir", dir])).toBe(1);
});
