import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db";
import { css, fonts } from "../src/render/assets";
import { esc, h, safeHref } from "../src/render/html";
import { sourceMark, sourcePlate } from "../src/render/mark";
import { renderPages } from "../src/render/pages";
import { renderSite } from "../src/render/site";
import type { Edition } from "../src/types";
import { exampleDay, exampleEdition } from "./render-example";

const HOSTILE = `<script>alert(1)</script>"><img src=x onerror=alert(2)>`;

function hostile(): Edition {
  const e = exampleEdition("2026-12-30", 3);
  e.picks.forEach((p, i) => {
    p.item.title = `${HOSTILE} ${i}`;
    p.item.sourceName = `"><svg onload=alert(3)>${i}`;
    p.item.url = i === 1 ? "javascript:alert(4)" : `https://example.org/x"onmouseover="alert(5)`;
    p.why = `You asked for "${HOSTILE}"`;
    p.item.teaser = `<b onclick=alert(6)>teaser</b> ${HOSTILE}`;
    if (p.writeUp) p.writeUp = { ...p.writeUp, inShort: HOSTILE, takeaways: [HOSTILE] };
  });
  e.writeUpNote = HOSTILE;
  e.failedSources = [{ name: HOSTILE, reason: HOSTILE }];
  e.busySources = [HOSTILE];
  e.day = { headline: HOSTILE, throughline: HOSTILE, groups: [{ label: HOSTILE, takes: [{ id: e.picks[1]!.item.id, take: HOSTILE }] }] };
  e.missed = [{ ...e.picks[0]!.item, id: "left" }, { ...e.picks[1]!.item, id: "left-too" }];
  return e;
}

test("nothing from a feed or a model reaches the page as markup", () => {
  const pages = renderPages([hostile(), { ...hostile(), date: "2026-12-29" }]);
  for (const html of Object.values(pages)) {
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<svg onload");
    expect(html).not.toContain("<b onclick");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain(`"onmouseover=`);
    expect(html).not.toContain(`data-save="{"`);
  }
  expect(pages["index.html"]).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(pages["index.html"]!.match(/data-save=/g)).toHaveLength(3); // two picks and one that was left out: the others have no web address to save
});

test("the day opens with its headline, then groups with a take each, the rest, and what was left out", () => {
  const html = renderPages([exampleDay()])["index.html"]!;
  const at = (s: string) => (expect(html).toContain(s), html.indexOf(s));
  const order = ["Old things that refuse", "A ferry two towns", 'id="lead"', "What automation left behind", "Three people who still climb", "Patience, measured", "Also worth a look", "14 more didn’t make your stack", "Who pays when the pier", "Not listed: 11"].map(at);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(html).not.toContain("Eight new Picks");
  expect(html.match(/today-row-title/g)!.length).toBeGreaterThanOrEqual(7 + 3);
});

test("an article opens in a new tab, in every list it is in, and an episode or video opens on its own page here", () => {
  const e = exampleEdition("2026-12-30");
  const article = e.picks.find((p) => p.item.kind === "article")!.item;
  e.missed = [{ ...article, id: "left", url: "https://example.org/left" }];
  const html = renderPages([e])["index.html"]!;
  const links = [...html.matchAll(/<a [^>]*>/g)].map((m) => m[0]);
  const to = (url: string) => links.filter((l) => l.includes(`href="${url}"`));
  expect(to(article.url).length).toBeGreaterThan(1);
  for (const l of [...to(article.url), ...to("https://example.org/left")]) expect(l).toContain(`target="_blank" rel="noopener noreferrer"`);
  const inside = links.filter((l) => /href="item\//.test(l));
  expect(inside.length).toBeGreaterThan(0);
  for (const l of inside) expect(l).not.toContain("target=");
});

test("html template escapes values, quotes and nested lists", () => {
  expect(esc(`<a href="x">&'`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
  expect(h`<p>${"<i>"}${["<b>", h`<u>`]}${null}${false}</p>`.text).toBe("<p>&lt;i&gt;&lt;b&gt;<u></p>");
  expect(safeHref("https://a.example/x?y=1")).toBe("https://a.example/x?y=1");
  expect(safeHref("javascript:alert(1)")).toBe("");
  expect(safeHref("//evil.example")).toBe("");
});

test("an episode shows its show notes, labelled, and never a model summary", () => {
  const e = exampleEdition("2026-12-30", 3);
  const episode = e.picks.find((p) => p.item.kind === "episode")!;
  episode.writeUp = { itemId: episode.item.id, inShort: "MODEL SUMMARY OF THE EPISODE", takeaways: ["MODEL TAKEAWAY"] };
  const html = renderPages([e])["index.html"]!;
  expect(html).not.toContain("MODEL SUMMARY");
  expect(html).not.toContain("MODEL TAKEAWAY");
  expect(html).toContain("Show notes");
  expect(html).toContain("Episode");
});

test("an episode with a transcript shows what was said, in short", () => {
  const e = exampleEdition("2026-12-30", 3);
  const episode = e.picks.find((p) => p.item.kind === "episode")!;
  episode.item.transcript = "Everything they said.";
  episode.writeUp = { itemId: episode.item.id, inShort: "MODEL SUMMARY OF THE EPISODE", takeaways: ["MODEL TAKEAWAY"] };
  const html = renderPages([e])["index.html"]!;
  expect(html).toContain("MODEL SUMMARY");
  expect(html).toContain("MODEL TAKEAWAY");
});

test("an article without a write-up shows its teaser, labelled as from the feed", () => {
  const e = exampleEdition("2026-12-30", 2);
  e.picks[1]!.writeUp = null;
  e.writeUps = "teasers only";
  e.writeUpNote = "claude not signed in";
  const html = renderPages([e])["index.html"]!;
  expect(html).toContain("From the feed");
  expect(html).toContain("write-ups: teasers only (claude not signed in)");
});

test("pages: today, each edition, the archive, and a footer with the build state", () => {
  const pages = renderPages([exampleEdition("2026-12-29", 5), exampleEdition("2026-12-30"), exampleEdition("2026-12-28", 0)]);
  expect(Object.keys(pages).sort()).toEqual(["2026-12-28/index.html", "2026-12-29/index.html", "2026-12-30/index.html", "archive/index.html", "history/index.html", "index.html", "item/2026-12-29-2.html", "item/2026-12-30-2.html", "item/2026-12-30-6.html", "saved/index.html"]);
  const today = pages["index.html"]!;
  expect(today).toContain("Eight new Picks");
  expect(today).toContain("Wednesday 30 December · 6 to read, 1 to hear, 1 to watch");
  expect(today).toContain("Built 06:31");
  expect(today).toContain("write-ups: ok");
  expect(today).toContain("Yesterday’s edition: Tuesday 29 December");
  expect(today).toContain("url(\"assets/fonts/piazzolla-latin.woff2\")");
  expect(today.match(/<details/g)).toHaveLength(7);
  expect(pages["2026-12-29/index.html"]).toContain("Five Picks");
  expect(pages["2026-12-29/index.html"]).toContain("url(\"../assets/fonts/piazzolla-latin.woff2\")");
  for (const page of Object.values(pages)) expect(page).not.toMatch(/<link[^>]+stylesheet/);
  expect(pages["2026-12-28/index.html"]).toContain("Nothing new today.");
  expect(pages["archive/index.html"]).toContain('href="../2026-12-30/index.html"');
  expect(pages["archive/index.html"]).toContain("December 2026");
});

test("every link between pages names a file, so the page also works opened from disk", () => {
  const pages = renderPages([exampleEdition("2026-12-30"), exampleEdition("2026-12-29"), exampleEdition("2026-12-28")]);
  for (const [path, html] of Object.entries(pages)) {
    const links = [...html.matchAll(/<a [^>]*?href="([^"]+)"/g)].map((m) => m[1]!).filter((l) => !/^(https?:|data:|#)/.test(l));
    expect(links.length).toBeGreaterThan(1);
    for (const l of links) expect(Object.keys(pages)).toContain(join(path, "..", l));
  }
});

test("the stale banner script is on today and the archive, and not on a past edition", () => {
  const pages = renderPages([exampleEdition("2026-12-30"), exampleEdition("2026-12-29")]);
  expect(pages["index.html"]).toContain('data-built="2026-12-30T');
  expect(pages["index.html"]).toContain("h>26");
  expect(pages["index.html"]).toContain("id=\"stale\"");
  expect(pages["archive/index.html"]).toContain("data-built=");
  expect(pages["2026-12-29/index.html"]).not.toContain("data-built=");
  expect(pages["2026-12-29/index.html"]).not.toContain("<script>");
});

test("a run that failed says so and why on today's page, instead of the out-of-date banner", () => {
  const pages = renderPages([exampleEdition("2026-12-30"), exampleEdition("2026-12-29")], { at: "2026-12-31T05:31:00Z", ok: false, reason: "No source answered <b>" });
  expect(pages["index.html"]).toContain("The last run failed");
  expect(pages["index.html"]).toContain("No source answered &lt;b&gt;");
  expect(pages["index.html"]).not.toContain("<script>");
  expect(pages["2026-12-29/index.html"]).not.toContain("The last run failed");
});

test("no editions yet gives a page that says what to run, and a date that is not a date makes no folder", () => {
  expect(renderPages([])["index.html"]).toContain("curio up");
  const pages = renderPages([{ ...exampleEdition("2026-12-01"), date: "../../etc" }, exampleEdition("2026-12-30")]);
  expect(Object.keys(pages).every((p) => !p.includes(".."))).toBe(true);
});

test("source marks are pure, escape the name, and differ by source", () => {
  expect(sourceMark("The Harbour Ledger")).toBe(sourceMark("The Harbour Ledger"));
  expect(sourceMark("The Harbour Ledger")).not.toBe(sourceMark("Slow Radio Collective"));
  expect(sourceMark("The Harbour Ledger")).toStartWith("<svg");
  expect(sourcePlate("The Harbour Ledger")).toContain('viewBox="0 0 320 180"');
  const labelled = sourceMark(`<img onerror=1> & co`, true);
  expect(labelled).not.toContain("<img");
  expect(labelled).toContain("&lt;IMG");
});

test("the css and fonts are embedded, light and dark, and every class the pages use is styled", () => {
  const style = css("");
  expect(style).toContain("@font-face");
  expect(style).toContain("prefers-color-scheme: dark");
  expect(style.length).toBeLessThan(60_000);
  for (const path of Object.values(fonts)) expect(Bun.file(path).size).toBeGreaterThan(1000);
  const html = Object.values(renderPages([exampleDay(), exampleEdition("2026-12-29", 5)])).join("\n");
  const used = new Set([...html.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1]!.split(/\s+/)));
  const unstyled = [...used].filter((c) => !style.includes(`.${c}`));
  expect(unstyled).toEqual([]);
});

test("renderSite builds site/ with assets, swaps it in, and a second build replaces it cleanly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "curio-render-"));
  const db = openDb(dir);
  const e = exampleEdition("2026-12-30", 3);
  for (const p of e.picks) {
    const i = p.item;
    db.run("insert into items (id, url, source_url, source_name, title, teaser, text, kind, minutes, published_at, first_seen_at) values (?,?,?,?,?,?,?,?,?,?,?)", [i.id, i.url, i.sourceUrl, i.sourceName, i.title, i.teaser, i.text, i.kind, i.minutes, i.publishedAt, i.firstSeenAt]);
  }
  db.run("insert into editions (date, built_at, left_out) values (?,?,?)", [e.date, e.builtAt, 4]);
  for (const p of e.picks) db.run("insert into picks (date, item_id, position, why, in_short, takeaways_json) values (?,?,?,?,?,?)", [e.date, p.item.id, p.position, p.why, p.writeUp?.inShort ?? null, JSON.stringify(p.writeUp?.takeaways ?? [])]);

  const first = await renderSite(db, dir);
  for (const page of ["index.html", "archive/index.html"]) {
    const icon = /<link rel="apple-touch-icon" href="([^"]+)">/.exec(readFileSync(join(dir, "site", page), "utf8"))![1]!;
    expect(readFileSync(join(dir, "site", page, "..", icon)).subarray(1, 4).toString()).toBe("PNG");
  }
  for (const page of ["index.html", `${e.date}/index.html`]) {
    const manifest = join(dir, "site", page, "..", /<link rel="manifest" href="([^"]+)">/.exec(readFileSync(join(dir, "site", page), "utf8"))![1]!);
    expect(join(manifest, "..", JSON.parse(readFileSync(manifest, "utf8")).start_url)).toBe(join(dir, "site", "index.html"));
  }
  expect(first.files).toBe(5 + 1 + 4 + 4); // pages, one episode, scripts, icon and manifest, fonts
  expect(readFileSync(join(dir, "site", "index.html"), "utf8")).toContain("Three new Picks");
  expect(readFileSync(join(dir, "site", "assets", "fonts", "piazzolla-latin.woff2")).length).toBeGreaterThan(1000);
  await renderSite(db, dir);
  expect(readdirSync(dir).filter((n) => n.startsWith(".site-")).sort()).toEqual([".site-a", ".site-b"]); // site is a symlink flipped by one rename
  expect(readlinkSync(join(dir, "site"))).toBe(".site-b");
  expect(existsSync(join(dir, "site", "index.html"))).toBe(true);
  unlinkSync(join(dir, "site"));
  symlinkSync(join(dir, ".site-b"), join(dir, "site")); // Windows links hold the whole path
  await renderSite(db, dir);
  expect(readlinkSync(join(dir, "site"))).toBe(".site-a");
  unlinkSync(join(dir, "site"));
  mkdirSync(join(dir, "site"));
  writeFileSync(join(dir, "site", "mine.txt"), "keep");
  expect(renderSite(db, dir)).rejects.toThrow("is a folder");
  expect(readFileSync(join(dir, "site", "mine.txt"), "utf8")).toBe("keep");
  db.close();
});
