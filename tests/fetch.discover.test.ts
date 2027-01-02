import { afterAll, describe, expect, test } from "bun:test";
import { findFeeds, inAnApp } from "../src/discover.ts";
import { UserError } from "../src/types.ts";

const feed = (title: string) => `<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title><item><title>x</title><link>https://e.example/x</link></item></channel></rss>`;
type Route = { body: string; type?: string; cookie?: string; needsCookie?: boolean };
const servers: ReturnType<typeof Bun.serve>[] = [];
afterAll(() => servers.forEach((s) => s.stop(true)));
function serve(routes: (port: number) => Record<string, Route>) {
  const srv: ReturnType<typeof Bun.serve> = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req): Response {
      const r = routes(srv.port!)[new URL(req.url).pathname];
      if (!r) return new Response("no", { status: 404 });
      const headers: Record<string, string> = { "content-type": r.type ?? "text/html" };
      if (r.cookie) headers["set-cookie"] = `${r.cookie}; Path=/`;
      if (r.needsCookie && !req.headers.get("cookie")?.includes("consent=1")) return new Response("<html>please accept</html>", { headers });
      return new Response(r.body, { headers });
    },
  });
  servers.push(srv);
  return `http://127.0.0.1:${srv.port}`;
}
const find = (u: string) => findFeeds(u, true);
const xml = "application/rss+xml";

describe("findFeeds", () => {
  const base = serve(() => ({
    "/site": { body: `<html><head><link rel="alternate" type="application/rss+xml" title="Site comments" href="/comments.xml"><link rel='alternate' type='application/atom+xml' title='Site' href='/real.xml?a=1&amp;b=2'></head></html>` },
    "/real.xml": { body: feed("Real"), type: xml },
    "/comments.xml": { body: feed("Comments on: Hello"), type: xml },
    "/direct": { body: feed("Direct"), type: xml },
    "/rss.xml": { body: feed("From a usual path"), type: xml },
    "/blog": { body: "<html>no links</html>" },
    "/news/feed": { body: feed("Comments on: A post"), type: xml },
  }));

  test("an address that is a feed is itself the answer", async () => {
    expect(await find(`${base}/direct`)).toEqual([{ url: `${base}/direct`, title: "Direct" }]);
  });
  test("links in the page, comments feeds left out, entities in href decoded", async () => {
    expect(await find(`${base}/site`)).toEqual([{ url: `${base}/real.xml?a=1&b=2`, title: "Real" }]);
  });
  test("no links: the usual paths", async () => {
    expect(await find(`${base}/blog`)).toEqual([{ url: `${base}/rss.xml`, title: "From a usual path" }]);
  });
  test("a feed over the page limit is read in full", async () => {
    const big = serve(() => ({ "/f": { body: feed("Big") + " ".repeat(2_100_000), type: xml } }));
    expect(await find(`${big}/f`)).toEqual([{ url: `${big}/f`, title: "Big" }]);
  });
  test("a consent gate that sets a cookie is passed once", async () => {
    const gate = serve(() => ({
      "/": { body: `<html>accept</html>`, cookie: "consent=1" },
      "/g": { body: `<html><link rel="alternate" type="application/rss+xml" href="/after.xml"></html>`, needsCookie: true, cookie: "consent=1" },
      "/after.xml": { body: feed("After the gate"), type: xml },
    }));
    expect(await find(`${gate}/g`)).toEqual([{ url: `${gate}/after.xml`, title: "After the gate" }]);
  });
  test("a one-folder address tries its folder, and a comments feed there is refused", async () => {
    const wp = serve(() => ({ "/news": { body: "<html></html>" }, "/news/feed": { body: feed("Comments on: A post"), type: xml } }));
    expect(await find(`${wp}/news`)).toEqual([]);
  });
  test("nothing found, unreachable and unusable input", async () => {
    const none = serve(() => ({ "/": { body: "<html>nothing</html>" } }));
    expect(await find(none)).toEqual([]);
    expect(await find("http://127.0.0.1:1/")).toEqual([]);
    await expect(findFeeds("not an address")).rejects.toBeInstanceOf(UserError);
    expect(await findFeeds(`${none}/`)).toEqual([]); // private, no opt-in: nothing is fetched
  });
});

test("a post without feeds leads to the feed its front page names", async () => {
  const site = serve(() => ({ "/2026/a-post": { body: "<html>words</html>" }, "/": { body: `<link rel="alternate" type="application/rss+xml" href="/all.xml">` }, "/all.xml": { body: feed("All posts"), type: xml } }));
  expect(await find(`${site}/2026/a-post`)).toEqual([{ url: `${site}/all.xml`, title: "All posts" }]);
});

test("a feed that no page names is found at a usual path", async () => {
  const site = serve(() => ({ "/": { body: `<a href="/feed.atom">feed</a>` }, "/feed.atom": { body: feed("Essays"), type: xml } }));
  expect(await find(site)).toEqual([{ url: `${site}/feed.atom`, title: "Essays" }]);
});

test("a feed link far down a long page is found", async () => {
  const site = serve(() => ({ "/": { body: `<html>${"x".repeat(900_000)}<link rel="alternate" type="application/rss+xml" href="/late.xml"></html>` }, "/late.xml": { body: feed("Late"), type: xml } }));
  expect(await find(`${site}/`)).toEqual([{ url: `${site}/late.xml`, title: "Late" }]);
});

test("a front page that is refused still gives the feed at a usual path", async () => {
  const site = serve(() => ({ "/feed": { body: feed("Behind the door"), type: xml } }));
  expect(await find(`${site}/`)).toEqual([{ url: `${site}/feed`, title: "Behind the door" }]);
});

describe("a newsletter with sections", () => {
  const section = `<link rel="alternate" type="application/rss+xml" href="/feed?sectionId=7">`;
  function letter(mainAnswers = true, front = "") {
    const srv: ReturnType<typeof Bun.serve> = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req): Response {
        const { pathname, search } = new URL(req.url);
        const page = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });
        if (pathname === "/feed" && (search || mainAnswers)) return new Response(feed(search ? "Tide Letter: Notices" : "Tide Letter"), { headers: { "content-type": xml } });
        if (pathname === "/p/a-post" || pathname === "/s/notices") return page(section);
        if (pathname === "/p/bare") return page("words");
        if (pathname === "/") return page(front);
        return new Response("no", { status: 404 });
      },
    });
    servers.push(srv);
    return `http://127.0.0.1:${srv.port}`;
  }
  const urls = async (u: string) => (await find(u)).map((f) => f.url);

  test("from a post the whole newsletter comes first, the section stays", async () => {
    const base = letter();
    expect(await urls(`${base}/p/a-post`)).toEqual([`${base}/feed`, `${base}/feed?sectionId=7`]);
  });
  test("the same when only the front page names the section", async () => {
    const base = letter(true, section);
    expect(await urls(`${base}/p/bare`)).toEqual([`${base}/feed`, `${base}/feed?sectionId=7`]);
  });
  test("a section's own page keeps the section first", async () => {
    const base = letter();
    expect(await urls(`${base}/s/notices`)).toEqual([`${base}/feed?sectionId=7`, `${base}/feed`]);
  });
  test("no main feed: the section's is used", async () => {
    const base = letter(false);
    expect(await urls(`${base}/p/a-post`)).toEqual([`${base}/feed?sectionId=7`]);
  });
});

test("a page that is refused still leads to the feed, by the front page or a usual path", async () => {
  const named = serve(() => ({ "/": { body: `<link rel="alternate" type="application/rss+xml" href="/all.xml">` }, "/all.xml": { body: feed("Named"), type: xml } }));
  expect(await find(`${named}/p/refused`)).toEqual([{ url: `${named}/all.xml`, title: "Named" }]);
  const unnamed = serve(() => ({ "/feed": { body: feed("Unnamed"), type: xml } }));
  expect(await find(`${unnamed}/p/refused`)).toEqual([{ url: `${unnamed}/feed`, title: "Unnamed" }]);
});

describe("links to an app", () => {
  const channel = "UC" + "a".repeat(22);
  const show = "s".repeat(22);
  const episodes = (title: string, episode: string) => feed(title).replace("<title>x</title>", `<title>${episode}</title>`);
  const embed = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { state: { data: { entity: { subtitle: "Harbour Talk", name: "Tides, part 2" } } } } } })}</script>`;
  const pages: Record<string, string> = {
    [`https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`]: feed("A Channel"),
    "https://www.youtube.com/@someone": `<html>"externalId":"${channel}"</html>`,
    "https://youtu.be/abcdefghijk": `<html>"externalChannelId":"${channel}"</html>`,
    "https://itunes.apple.com/lookup?id=42&entity=podcast": JSON.stringify({ results: [{ collectionName: "Harbour Talk", feedUrl: "https://right.example/feed" }] }),
    [`https://open.spotify.com/embed/show/${show}`]: embed,
    "https://itunes.apple.com/search?media=podcast&limit=10&term=Harbour%20Talk": JSON.stringify({ results: [{ collectionName: "Harbour Talk", feedUrl: "https://namesake.example/feed" }, { collectionName: "Harbour Talk Daily", feedUrl: "https://other.example/feed" }, { collectionName: "harbour talk", feedUrl: "https://right.example/feed" }] }),
    "https://namesake.example/feed": episodes("Harbour Talk", "Boats"),
    "https://right.example/feed": episodes("Harbour Talk", "Tides, Part 2"),
  };
  const get = async (url: string) => (pages[url] ? { status: 200, url, headers: new Headers(), body: new TextEncoder().encode(pages[url]) } : null);
  const ask = (u: string) => inAnApp(new URL(u), get);

  test("YouTube, by channel, name or video", async () => {
    for (const u of [`https://www.youtube.com/channel/${channel}/videos`, "https://www.youtube.com/@someone", "https://youtu.be/abcdefghijk"]) expect((await ask(u))?.[0]?.title).toBe("A Channel");
  });
  test("Apple Podcasts, through Apple's own directory", async () => {
    expect(await ask("https://podcasts.apple.com/be/podcast/harbour-talk/id42")).toEqual([{ url: "https://right.example/feed", title: "Harbour Talk" }]);
  });
  test("Spotify takes the show that has the latest episode, not a namesake", async () => {
    expect(await ask(`https://open.spotify.com/intl-nl/show/${show}`)).toEqual([{ url: "https://right.example/feed", title: "Harbour Talk" }]);
    expect(await ask("https://open.spotify.com/episode/abc")).toEqual([]);
  });
  test("any other address is not an app", async () => {
    expect(await ask("https://harbour.example/")).toBeNull();
  });
});
