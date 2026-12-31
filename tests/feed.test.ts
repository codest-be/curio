import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { canonicalUrl, itemId } from "../src/canonical.ts";
import { decodeFeed, parseDate, parseFeed } from "../src/feed.ts";
import { UserError } from "../src/types.ts";

const bytes = (n: string) => new Uint8Array(readFileSync(new URL(`./fixtures/feeds/${n}`, import.meta.url)));
const load = (n: string, url = "https://x.example/feed") => parseFeed(decodeFeed(bytes(n)), url);

describe("parseFeed", () => {
  test("rss: entities, markup stripped, guid fallback, entries without an address dropped", () => {
    const f = load("rss.xml", "https://garden.example/feed.xml");
    expect(f.name).toBe("Garden Notes & Tools");
    expect(f.items.map((i) => i.url)).toEqual(["https://www.garden.example/roses/?utm_source=rss&ref=feed#top", "https://garden.example/compost"]);
    const roses = f.items[0]!;
    expect(roses.text).toBe("Cut just above a bud.\nThen clean the tools & wait.");
    expect(roses.teaser).toBe("Short summary of the roses post, café style.");
    expect(roses.publishedAt).toBe("2026-12-28T07:30:00.000Z");
    expect(f.items[1]!.publishedAt).toBe("2026-12-27T10:00:00.000Z");
  });
  test("a feed made of a million tags is refused before it is parsed", () => {
    expect(() => parseFeed(`<rss><channel><item><title>${"<b/>".repeat(1_000_001)}</title></item></channel></rss>`, "https://x.example/feed")).toThrow("too many for a real feed");
  });
  test("atom: relative alternate link, xhtml body, published beats updated", () => {
    const f = load("atom.xml", "https://atom.example/feed");
    expect(f.name).toBe("Atom & Co");
    expect(f.items[0]).toMatchObject({ url: "https://atom.example/posts/one", text: "Full body in xhtml.", teaser: "The summary.", publishedAt: "2026-12-26T14:00:00.000Z" });
    expect(f.items[1]).toMatchObject({ url: "https://atom.example/posts/two", text: "Plain text content", publishedAt: "2026-12-25T00:00:00.000Z" });
  });
  test("rdf", () => {
    const f = load("rdf.xml");
    expect(f.name).toBe("Old School RDF");
    expect(f.items).toHaveLength(1);
    expect(f.items[0]).toMatchObject({ title: "RDF item", teaser: "From the RSS 1.0 days.", publishedAt: "2026-12-20T12:00:00.000Z" });
  });
  test("podcast: the transcript link in the easiest format wins, resolved against the feed", () => {
    const xml = `<rss xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>P</title><item><title>One</title><link>https://p.example/1</link>
      <podcast:transcript url="/1.html" type="text/html"/><podcast:transcript url="/1.vtt?a=1&amp;b=2" type="text/vtt"/></item>
      <item><title>Two</title><link>https://p.example/2</link></item></channel></rss>`;
    expect(parseFeed(xml, "https://p.example/feed").items.map((i) => i.transcriptUrl)).toEqual(["https://p.example/1.vtt?a=1&b=2", null]);
  });
  test("an episode without a page links to its recording", () => {
    const xml = `<rss><channel><title>P</title><item><title>One</title><guid isPermaLink="false">Buzzsprout-1</guid><enclosure url="https://cdn.example/1.mp3" type="audio/mpeg"/></item></channel></rss>`;
    expect(parseFeed(xml, "https://p.example/feed").items[0]).toMatchObject({ url: "https://cdn.example/1.mp3", kind: "episode" });
  });
  test("a newsletter with a voice-over stays an article", () => {
    const xml = `<rss><channel><title>N</title><item><title>One</title><link>https://n.example/1</link><description>${"word ".repeat(300)}</description><enclosure url="https://cdn.example/1.mp3" type="audio/mpeg"/></item></channel></rss>`;
    expect(parseFeed(xml, "https://n.example/feed").items[0]!.kind).toBe("article");
  });
  test("podcast: episodes with minutes from the duration", () => {
    const [a, b] = load("podcast.xml").items;
    expect(a).toMatchObject({ kind: "episode", minutes: 63, text: "Show notes about soil." });
    expect(b).toMatchObject({ kind: "episode", minutes: 45, text: "" });
  });
  test("youtube channel feed", () => {
    expect(load("youtube.xml").items[0]).toMatchObject({ kind: "video", title: "A video", text: "What the video is about.", minutes: null });
  });
  test("a feed without bodies still gives items", () => {
    expect(load("nobody.xml").items[0]).toMatchObject({ title: "Just a title", text: "", teaser: "", kind: "article", minutes: null });
  });
  test("odd dates become null or UTC, never the machine's zone", () => {
    expect(load("odd.xml").items.map((i) => i.publishedAt)).toEqual(["2026-12-28T10:00:00.000Z", "2026-12-28T10:00:00.000Z", null, null, "2026-12-28T10:00:00.000Z"]);
    expect(parseDate("")).toBeNull();
  });
  test("encodings: declared latin1 and utf-16 with a byte-order mark", () => {
    expect(load("latin1.xml").name).toBe("Café Français");
    expect(load("latin1.xml").items[0]!.title).toBe("crème brûlée");
    expect(load("utf16.xml").name).toBe("Wide ü");
    expect(decodeFeed(new TextEncoder().encode('<rss><channel><title>x</title></channel></rss>'), "text/xml; charset=nonsense")).toContain("<rss>");
  });
  test("a page is not a feed, and says what to do", () => {
    expect(() => load("notfeed.html")).toThrow(UserError);
    expect(() => parseFeed("", "https://x.example/")).toThrow(/not a feed/);
  });
  test("a real feed has thousands of entities", () => {
    const xml = `<rss><channel><title>T</title><item><title>x</title><link>https://e.example/1</link><description>${"&lt;p&gt;a &amp; b&lt;/p&gt;".repeat(2000)}</description></item></channel></rss>`;
    expect(parseFeed(xml, "https://e.example/f").items[0]!.text.startsWith("a & b")).toBe(true);
  });
  test("entity bombs are refused or bounded", () => {
    let name = "";
    try {
      name = load("bomb.xml").name;
    } catch (e) {
      expect(e).toBeInstanceOf(UserError);
    }
    expect(name.length).toBeLessThan(200_000);
  });
});

describe("canonicalUrl", () => {
  test.each([
    ["http://www.Example.com/a/?utm_source=x&b=2&a=1&fbclid=z&gclid=1&mc_cid=3&ref=keep#frag", "https://example.com/a?a=1&b=2&ref=keep"],
    ["https://example.com/", "https://example.com"],
    ["https://example.com:8443/p/", "https://example.com:8443/p"],
    ["https://example.com/p?u=a/", "https://example.com/p?u=a%2F"],
  ])("%s", (input, want) => expect(canonicalUrl(input)).toBe(want));
  test("same article, same id", () => {
    expect(itemId("http://www.example.com/p/?utm_medium=x#y")).toBe(itemId("https://example.com/p"));
    expect(itemId("https://example.com/p")).toMatch(/^[0-9a-f]{64}$/);
    expect(itemId("https://example.com/p")).not.toBe(itemId("https://example.com/q"));
  });
  test("garbage throws", () => expect(() => canonicalUrl("not a url")).toThrow());
});

test("a YouTube Short is not an item", () => {
  const entry = (path: string) => `<entry><title>${path}</title><link rel="alternate" href="https://www.youtube.com/${path}"/></entry>`;
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><title>C</title>${entry("shorts/abcdefghijk")}${entry("watch?v=abcdefghijk")}</feed>`;
  expect(parseFeed(xml, "https://www.youtube.com/feeds/videos.xml").items.map((i) => i.title)).toEqual(["watch?v=abcdefghijk"]);
});

test("a feed that is cut off is a failure, not an empty feed", () => {
  expect(() => parseFeed("<rss><channel><title>x</title><item><title>oops", "http://x/f")).toThrow("cut off");
});
