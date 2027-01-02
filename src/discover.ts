import { decodeFeed, parseFeed } from "./feed.ts";
import { guardedFetch, NetError, type NetResponse } from "./net.ts";
import { UserError } from "./types.ts";

const PAGE_BYTES = 2 * 1024 * 1024; // YouTube names its feed after 886 KB
const FEED_BYTES = 25 * 1024 * 1024;
const PATHS = ["/feed", "/feed/", "/rss", "/rss.xml", "/atom.xml", "/feed.atom", "/feed.xml", "/index.xml", "/feeds/posts/default"];
const MAX_LINKED = 6;
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const BAD = (input: string) => new UserError(`"${input}" is not an address`, "Use a site or feed address such as https://example.com");

type Found = { url: string; title: string };

async function getPage(url: string, allowPrivate: boolean, cookie?: string, bytes = PAGE_BYTES, lost?: (how: "timeout" | "network") => void): Promise<NetResponse | null> {
  try {
    const r = await guardedFetch(url, { maxBytes: bytes, truncate: bytes === PAGE_BYTES, timeoutMs: 10_000, allowPrivate, headers: cookie ? { cookie } : undefined });
    return r.status === 200 ? r : null;
  } catch (e) {
    if (e instanceof NetError && (e.kind === "timeout" || e.kind === "network")) lost?.(e.kind);
    return null;
  }
}

function asFeed(r: NetResponse): Found | null {
  try {
    const f = parseFeed(decodeFeed(r.body, r.headers.get("content-type")), r.url);
    return /^comments (on|for)\b/i.test(f.name) ? null : { url: r.url, title: f.name || new URL(r.url).hostname }; // a WordPress post's feed/ is its comments
  } catch {
    return null;
  }
}

function linkedFeeds(html: string, base: string): string[] {
  const out: string[] = [];
  for (const tag of html.match(/<link\b[^<>]*>/gi) ?? []) {
    const attr = (n: string) => tag.match(new RegExp(`\\b${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"))?.slice(1).find((x) => x !== undefined);
    if (!/\balternate\b/i.test(attr("rel") ?? "") || !/(rss|atom|rdf)\+xml/i.test(attr("type") ?? "")) continue;
    if (/comments/i.test(attr("title") ?? "") || /\/comments\b/i.test(attr("href") ?? "")) continue;
    try {
      const u = new URL((attr("href") ?? "").replace(/&amp;/g, "&"), base);
      if (u.protocol === "http:" || u.protocol === "https:") out.push(u.href);
    } catch {}
  }
  return [...new Set(out)];
}

/** Substack's post names only the feed of its section: the whole newsletter's goes before it, except from the section's own page. */
const withNewsletter = (links: string[], page: URL) =>
  links.flatMap((link) => {
    const whole = new URL(link);
    if (!whole.searchParams.has("sectionId")) return [link];
    whole.searchParams.delete("sectionId");
    return page.pathname.startsWith("/s/") ? [link, whole.href] : [whole.href, link];
  });

const json = (r: NetResponse | null) => {
  try {
    return r && JSON.parse(new TextDecoder().decode(r.body));
  } catch {
    return null;
  }
};
const sameName = (a: string, b: string) => a.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "") === b.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Links to a channel or a show in an app. Null when the address is something else. */
export async function inAnApp(url: URL, get: typeof getPage = getPage): Promise<Found[] | null> {
  const applePodcasts = async (ask: string) => {
    const answer = json(await get(`https://itunes.apple.com/${ask}`, false)) as { results?: { collectionName?: string; feedUrl?: string }[] } | null;
    return (answer?.results ?? []).flatMap((r) => (r.feedUrl ? [{ name: r.collectionName ?? "", url: r.feedUrl }] : []));
  };
  const feedAt = async (url: string, holding?: string): Promise<Found | null> => {
    const r = await get(url, false, undefined, FEED_BYTES);
    const found = r && asFeed(r);
    if (!found || !holding) return found;
    return parseFeed(decodeFeed(r.body, r.headers.get("content-type")), r.url).items.some((i) => sameName(i.title, holding)) ? found : null;
  };
  const host = url.hostname.replace(/^(www|m)\./, "");
  const one = (f: Found | null) => (f ? [f] : []);
  if (host === "youtube.com" || host === "youtu.be") {
    let id = /^\/channel\/(UC[\w-]{22})/.exec(url.pathname)?.[1];
    if (!id && url.pathname.length > 1 && !url.pathname.startsWith("/feeds/")) {
      const page = await get(url.href, false);
      id = page ? /"external(?:Channel)?Id":"(UC[\w-]{22})"/.exec(new TextDecoder().decode(page.body))?.[1] : undefined;
    }
    return id ? one(await feedAt(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`)) : null;
  }
  if (host === "podcasts.apple.com" || host === "itunes.apple.com") {
    const id = /\/id(\d{1,18})\/?$/.exec(url.pathname)?.[1];
    const show = id ? (await applePodcasts(`lookup?id=${id}&entity=podcast`))[0] : undefined;
    return show ? one(await feedAt(show.url)) : [];
  }
  if (host === "open.spotify.com") {
    const id = /^\/(?:intl-[a-z-]+\/)?show\/([A-Za-z0-9]{22})\/?$/i.exec(url.pathname)?.[1];
    const page = id ? await get(`https://open.spotify.com/embed/show/${id}`, false) : null;
    const data = page && /<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s.exec(new TextDecoder().decode(page.body))?.[1];
    let latest: { subtitle?: string; name?: string } | undefined;
    try {
      latest = data ? JSON.parse(data).props.pageProps.state.data.entity : undefined;
    } catch {}
    const { subtitle: show, name: episode } = latest ?? {};
    if (!show || !episode) return [];
    // Spotify names no feed, and several shows can share a name: the latest episode is the proof
    const namesakes = (await applePodcasts(`search?media=podcast&limit=10&term=${encodeURIComponent(show)}`)).filter((s) => sameName(s.name, show)).slice(0, 5);
    for (const s of namesakes) {
      const found = await feedAt(s.url, episode);
      if (found) return [found];
    }
    return [];
  }
  return null;
}

/** Feeds at or near an address: the page itself, the feeds it links to, those of the front page, then the usual paths. */
export async function findFeeds(input: string, allowPrivate = false): Promise<Found[]> {
  const raw = input.trim();
  if (!raw || /\s/.test(raw)) throw BAD(input);
  let url: URL;
  try {
    url = new URL(SCHEME.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw BAD(input);
  }
  const app = await inAnApp(url);
  if (app) return app;
  const other = new URL(url.href);
  other.hostname = url.hostname.startsWith("www.") ? url.hostname.slice(4) : `www.${url.hostname}`;
  const variants = [url.href, other.href];
  if (!SCHEME.test(raw)) variants.push(`http://${raw}`);

  let lost: "timeout" | "network" | null = null; // the last request that got no answer
  const ask = (u: string, bytes?: number) => {
    lost = null;
    return getPage(u, allowPrivate, undefined, bytes, (how) => (lost = how));
  };
  let page: NetResponse | null = null;
  // a page that took too long will not be quicker under its other name
  for (const v of variants) if ((page = await ask(v)) || lost === "timeout") break;
  const found: Found[] = [];
  const tried = new Set<string>();
  const verify = async (u: string) => {
    if (tried.has(u)) return false;
    tried.add(u);
    const r = await ask(u, FEED_BYTES);
    const f = r && asFeed(r);
    if (f && !found.some((x) => x.url === f.url)) found.push(f);
    return !!f;
  };

  if (page) {
    const xml = /^\s*<(\?xml|rss|feed|rdf:RDF)/i.test(new TextDecoder().decode(page.body.subarray(0, 100)));
    const self = xml ? asFeed((await getPage(page.url, allowPrivate, undefined, FEED_BYTES)) ?? page) : null; // again in full: it may be longer than the page limit
    if (self) return [self];

    let links = linkedFeeds(new TextDecoder().decode(page.body), page.url);
    const cookies = page.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    if (!links.length && cookies) {
      const again = await getPage(page.url, allowPrivate, cookies); // a consent gate that hands out a cookie
      if (again) links = linkedFeeds(new TextDecoder().decode(again.body), again.url);
    }
    for (const l of withNewsletter(links, url).slice(0, MAX_LINKED)) await verify(l);
    if (found.length) return found;
  }

  // also when the page is refused: some sites keep a program out of their pages and still serve the feed
  const base = new URL(page?.url ?? url.href);
  if (base.pathname !== "/") {
    const front = await ask(`${base.origin}/`);
    if (front) for (const l of withNewsletter(linkedFeeds(new TextDecoder().decode(front.body), front.url), url).slice(0, MAX_LINKED)) await verify(l);
    else if (!page && lost) return found; // the site itself does not answer
    if (found.length) return found;
  }

  const segments = base.pathname.split("/").filter(Boolean);
  const roots = [base.origin, ...(segments.length === 1 ? [`${base.origin}/${segments[0]}`] : [])];
  for (const root of roots) for (const p of PATHS) if ((await verify(root + p)) || lost) return found;
  return found;
}
