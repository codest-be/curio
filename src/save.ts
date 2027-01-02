import { itemId } from "./canonical.ts";
import { openDb } from "./db.ts";
import { findFeeds } from "./discover.ts";
import { clip, decodeFeed, oneLine, parseFeed, readingMinutes, type FeedEntry } from "./feed.ts";
import { isBotCheck, readPage } from "./fetch.ts";
import { blockedHost, guardedFetch } from "./net.ts";
import { setSaved } from "./saved.ts";
import { addFeeds } from "./setup.ts";
import { asUserError } from "./trouble.ts";
import { UserError } from "./types.ts";
import { bare, clean } from "./workflow.ts";
import { readSources } from "./workspace.ts";

const MIN_WORDS = 50;
const LOGIN_WORDS = 300;
const NOT_A_BLOG = /(^|\.)(youtube\.com|youtu\.be|spotify\.com|podcasts\.apple\.com)$/i;

const NOTHING = "Nothing was saved.";
const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const host = (url: string) => new URL(url).hostname.replace(/^www\./, "");
const path = (url: string) => new URL(url).pathname.replace(/\/+$/, "");
const isFrontPage = (url: string) => path(url) === "" && !new URL(url).search;

function address(input: string): string {
  const raw = input.trim();
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  if (/\s/.test(raw) || !URL.canParse(full) || !/^https?:$/.test(new URL(full).protocol))
    throw new UserError(`"${clean(input, 120)}" is not a web address`, "Give the address of one blog article, such as https://example.com/blog/a-post");
  if (NOT_A_BLOG.test(new URL(full).hostname)) throw new UserError("curio save takes blog articles, not videos or podcasts", "To follow the channel or show: curio find <its address>, and paste the line into sources.txt.");
  if (isFrontPage(full)) throw new UserError("That is the front page of a site, not one article", "Give the address of one post. To follow the site: curio find <its address>.");
  return full;
}

const USUAL = /^((feed|rss|atom)(\.(xml|rss|atom))?|index\.(xml|rss|atom))$/i;

/** The same blog under another address of its feed: same site and query, same folder, and a usual file name or the same feed name. */
function sameBlog(a: { url: string; name?: string | null }, b: { url: string; name?: string | null }): boolean {
  const parts = ({ url }: { url: string }) => {
    const path = new URL(url).pathname.split("/").filter(Boolean);
    let end = path.length;
    while (end && USUAL.test(path[end - 1]!)) end--;
    const usual = end < path.length;
    return { site: host(url) + new URL(url).search, folder: path.slice(0, usual ? end : -1).join("/"), usual };
  };
  const [x, y] = [parts(a), parts(b)];
  return x.site === y.site && x.folder === y.folder && ((x.usual && y.usual) || (!!a.name && a.name === b.name));
}

async function article(url: string, allowPrivate: boolean) {
  const shown = clean(bare(url), 120);
  let page;
  try {
    page = await readPage(url, allowPrivate);
  } catch (e) {
    throw new UserError(`Could not read ${shown}: ${clean(asUserError(e).message, 160)}`, `${NOTHING} Check the address, or try again later.`);
  }
  if (page.status !== 200) throw new UserError(`${shown} answered HTTP ${page.status}`, `${NOTHING} Check the address; the page may need a login or keep programs out.`);
  const read = page.article;
  if (!read) throw new UserError(`${shown} is not a web page Curio can read`, `${NOTHING} Give the address of one blog article.`);
  if (isBotCheck(read.text)) throw new UserError(`${shown} shows a check for robots, not the article`, `${NOTHING} Curio cannot get past it.`);
  const words = wordCount(read.text);
  if (words < MIN_WORDS || (read.password && words < LOGIN_WORDS) || isFrontPage(page.url))
    throw new UserError(`No article found at ${shown}: a login wall, or a page that is not an article`, `${NOTHING} Give the address of one post that anyone can read.`);

  // the page may name its own address; only on the same site, so a page cannot pass for another site's post
  let own: string | null = null;
  try {
    const named = read.canonical ? new URL(read.canonical, page.url).href : null;
    if (named && /^https?:/.test(named) && host(named) === host(page.url) && !isFrontPage(named)) own = named;
  } catch {}
  const title = clean(read.title.replace(/\s+/g, " "), 300) || clip(oneLine(read.text), 80);
  return { url: own ?? page.url, addresses: [url, page.url, ...(own ? [own] : [])], title, text: read.text.slice(0, 20_000), minutes: readingMinutes(words) };
}

async function entries(feed: string, allowPrivate: boolean): Promise<FeedEntry[]> {
  try {
    const r = await guardedFetch(feed, { maxBytes: 16 * 1024 * 1024, allowPrivate });
    return r.status === 200 ? parseFeed(decodeFeed(r.body, r.headers.get("content-type")), r.url).items : [];
  } catch {
    return [];
  }
}

const idOf = (url: string) => {
  try {
    return itemId(url);
  } catch {
    return "";
  }
};

type Stored = { id: string; url: string; title: string; source_url: string; source_name: string; minutes: number | null };

/** `curio save`: one article into the Saved list, and its blog into sources.txt. Returns what to print. */
export async function save(ws: string, input: string, now: Date, allowPrivate = false): Promise<string[]> {
  const url = address(input);
  const sources = readSources(ws);
  const db = openDb(ws);
  try {
    const stored = (urls: string[]) => {
      for (const u of urls) {
        const row = db.query("select id, url, title, source_url, source_name, minutes from items where id = ?").get(idOf(u)) as Stored | null;
        if (row) return row;
      }
      return null;
    };
    let item = stored([url]);
    const page = item ? null : await article(url, allowPrivate);
    if (page) item = stored(page.addresses);

    let followed = sources.find((s) => s.url === item?.source_url);
    const feeds = followed ? [] : await findFeeds(page?.url ?? item!.url, allowPrivate);
    const have = new Map(sources.map((s) => [itemId(s.url), s]));
    followed ??= feeds.map((f) => have.get(itemId(f.url))).find((s) => s !== undefined);
    const storedName = (url: string) => (db.query("select name from sources where url = ?").get(url) as { name: string | null } | null)?.name;
    followed ??= sources.find((s) => feeds.some((f) => sameBlog({ url: s.url, name: storedName(s.url) }, { url: f.url, name: f.title })));
    const found = followed ? undefined : feeds[0];
    const feed = followed?.url ?? found?.url;

    let entry: FeedEntry | undefined;
    if (!item && page && feed) {
      const listed = await entries(feed, allowPrivate || !!followed?.allowPrivate);
      const ids = new Set(page.addresses.map(idOf));
      // a feed can link a post by another address than the page's own: then the same title on the same site is it
      entry = listed.find((e) => ids.has(idOf(e.url))) ?? listed.find((e) => host(e.url) === host(page.url) && plain(e.title) === plain(page.title));
      const below = listed.filter((e) => host(e.url) === host(page.url) && path(e.url).startsWith(`${path(page.url)}/`));
      if (!entry && below.length > 1) throw new UserError("That is a list of posts, not one article", `${NOTHING} Give the address of one post, such as ${clean(below[0]!.url, 160)}`);
      if (entry) item = stored([entry.url]);
    }

    const followedName = followed && (followed.label ?? storedName(followed.url));
    const isNew = db.transaction(() => {
      if (!item) {
        const of = entry?.url ?? page!.url;
        item = {
          id: itemId(of), url: of, title: entry?.title ?? page!.title, minutes: page!.minutes,
          source_url: feed ?? `${new URL(page!.url).origin}/`, source_name: followedName ?? found?.title ?? host(page!.url),
        };
        db.run("insert or ignore into items (id, url, source_url, source_name, title, teaser, text, kind, minutes, published_at, first_seen_at) values (?,?,?,?,?,?,?,'article',?,?,?)",
          [item.id, item.url, item.source_url, item.source_name, item.title, clip(oneLine(page!.text), 300), page!.text, item.minutes, entry?.publishedAt ?? null, now.toISOString()]);
      }
      const before = db.query("select 1 from saves where item_id = ?").get(item.id);
      setSaved(db, item.id, true, now);
      // one that is on a page stays there, also after `up --fresh`
      db.run("update items set by_hand = 1 where id = ?1 and not exists (select 1 from picks where item_id = ?1)", [item.id]);
      return !before;
    })();

    const line = found && addFeeds(ws, [found])[0];
    const saved = item!;
    return [
      `${isNew ? "Saved" : "Already saved"} under To read: ${clean(saved.title, 300)} (${clean(saved.source_name)}${saved.minutes ? `, ${saved.minutes} min` : ""})`,
      clean(bare(saved.url), 300),
      line ? `Added to sources.txt: ${line}`
        : feed ? `Already followed: ${clean(bare(feed), 200)}. sources.txt is unchanged.`
        : "No feed found, so this blog could not be followed. sources.txt is unchanged.",
    ];
  } finally {
    db.close();
  }
}
