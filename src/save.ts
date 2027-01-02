import { itemId } from "./canonical.ts";
import { openDb } from "./db.ts";
import { findFeeds } from "./discover.ts";
import { clip, decodeFeed, oneLine, parseFeed, readingMinutes, type FeedEntry } from "./feed.ts";
import { isBotCheck, readPage } from "./fetch.ts";
import { blockedHost, guardedFetch, NetError } from "./net.ts";
import { setSaved } from "./saved.ts";
import { addFeeds } from "./setup.ts";
import { asUserError } from "./trouble.ts";
import { UserError } from "./types.ts";
import { bare, clean } from "./workflow.ts";
import { readSources } from "./workspace.ts";

const MIN_WORDS = 50;
const GONE = [404, 410];
const NOT_A_TITLE = /just a moment|attention required|access denied|forbidden|captcha|are you (a )?(human|robot)|verify you|security check|checking your browser|^(sign|log) ?in\b|^subscribe\b/i;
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

/** The last words of an address, for a page that gives no title. */
function titleFromAddress(url: string): string {
  for (const part of new URL(url).pathname.split("/").reverse()) {
    let name = part;
    try {
      name = decodeURIComponent(part);
    } catch {}
    name = name.replace(/\.[a-z0-9]{1,5}$/i, "").replace(/-[0-9a-f]{8,}$/i, "").replace(/[-_+\s]+/g, " ").trim();
    if (/\p{L}/u.test(name)) return name[0]!.toUpperCase() + name.slice(1);
  }
  return host(url);
}

type Page = { url: string; addresses: string[]; title: string; text: string; minutes: number | null };

/** The page at an address. One that cannot be read has no `text`: its link is still worth saving. */
async function article(url: string, allowPrivate: boolean): Promise<Page> {
  const shown = clean(bare(url), 120);
  const unread = (title = "", ...also: string[]): Page => {
    const own = clean(title.replace(/\s+/g, " "), 300);
    return { url, addresses: [url, ...also], title: own && !NOT_A_TITLE.test(own) ? own : clean(titleFromAddress(url), 300), text: "", minutes: null };
  };
  let page;
  try {
    page = await readPage(url, allowPrivate);
  } catch (e) {
    // refused: an address Curio may not open, and one where nothing is
    const nothingThere = e instanceof UserError || (e instanceof NetError && (e.kind === "blocked" || /cannot resolve|ECONNREFUSED/i.test(e.message)));
    if (!nothingThere) return unread();
    throw new UserError(`Could not read ${shown}: ${clean(asUserError(e).message, 160)}`, `${NOTHING} Check the address, or try again later.`);
  }
  if (GONE.includes(page.status)) throw new UserError(`${shown} answered HTTP ${page.status}`, `${NOTHING} Check the address.`);
  if (isFrontPage(page.url)) throw new UserError(`${shown} leads to the front page of the site, not to one article`, `${NOTHING} Give the address of one post that anyone can read.`);
  const read = page.article;
  if (!read) return unread("", page.url);
  const words = wordCount(read.text);
  if (isBotCheck(read.text) || words < MIN_WORDS || (read.password && words < LOGIN_WORDS)) return unread(read.title, page.url);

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

/** The same post, when only one of the two addresses has words after "?". Medium's feed adds `source`. */
function sameLink(entry: string, addresses: string[]): boolean {
  if (!URL.canParse(entry)) return false;
  const listed = new URL(entry);
  listed.searchParams.delete("source");
  return addresses.some((a) => {
    const given = new URL(a);
    given.searchParams.delete("source");
    if (path(a) === "" || (given.search && listed.search && idOf(given.href) !== idOf(listed.href))) return false;
    return idOf(given.href.split("?")[0]!) === idOf(listed.href.split("?")[0]!);
  });
}

type Stored = { id: string; url: string; title: string; source_url: string; source_name: string; minutes: number | null; unread: number | boolean };

/** `curio save`: one article into the Saved list, and its blog into sources.txt. Returns what to print. */
export async function save(ws: string, input: string, now: Date, allowPrivate = false): Promise<string[]> {
  const url = address(input);
  const sources = readSources(ws);
  const db = openDb(ws);
  try {
    const stored = (urls: string[]) => {
      for (const u of urls) {
        const row = db.query("select id, url, title, source_url, source_name, minutes, text = '' as unread from items where id = ?").get(idOf(u)) as Stored | null;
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
    const ids = new Set((page?.addresses ?? [item!.url]).map(idOf));
    const isIt = (e: FeedEntry) => ids.has(idOf(e.url)) || sameLink(e.url, page?.addresses ?? [item!.url]);
    // the person can know a feed that the site does not give away: the one that holds the article is its feed
    const sameSite = followed || feeds.length ? [] : sources.filter((s) => host(s.url) === host(page?.url ?? item!.url));
    for (const s of sameSite) if (!followed && (await entries(s.url, allowPrivate || s.allowPrivate)).some(isIt)) followed = s;
    const found = followed ? undefined : feeds[0];
    const feed = followed?.url ?? found?.url;

    let entry: FeedEntry | undefined;
    if (!item && page && feed) {
      const listed = await entries(feed, allowPrivate || !!followed?.allowPrivate);
      // a feed can link a post by another address than the page's own: then the same title on the same site is it
      entry =
        listed.find((e) => ids.has(idOf(e.url))) ??
        listed.find(isIt) ??
        (page.text ? listed.find((e) => host(e.url) === host(page.url) && plain(e.title) === plain(page.title)) : undefined);
      // an address such as /?p=3 has no path of its own, so nothing can be below it
      const below = path(page.url) ? listed.filter((e) => host(e.url) === host(page.url) && path(e.url).startsWith(`${path(page.url)}/`)) : [];
      if (!entry && below.length > 1) throw new UserError("That is a list of posts, not one article", `${NOTHING} Give the address of one post, such as ${clean(below[0]!.url, 160)}`);
      if (entry) item = stored([entry.url]);
    }

    const followedName = followed && (followed.label ?? storedName(followed.url));
    // "Medium" on a Medium blog names the platform, not the post
    const platform = page && !page.text && !entry && ` ${plain(followedName ?? found?.title ?? "")} `.includes(` ${plain(page.title)} `);
    const isNew = db.transaction(() => {
      if (!item) {
        const of = entry?.url ?? page!.url;
        const text = page!.text || (entry?.text ?? "");
        item = {
          id: itemId(of), url: of, title: entry?.title || (platform ? titleFromAddress(page!.url) : page!.title), minutes: page!.text ? page!.minutes : (entry?.minutes ?? null), unread: !text,
          source_url: feed ?? `${new URL(page!.url).origin}/`, source_name: followedName ?? found?.title ?? host(page!.url),
        };
        db.run("insert or ignore into items (id, url, source_url, source_name, title, teaser, text, kind, minutes, published_at, first_seen_at) values (?,?,?,?,?,?,?,'article',?,?,?)",
          [item.id, item.url, item.source_url, item.source_name, item.title, clip(oneLine(text), 300), text, item.minutes, entry?.publishedAt ?? null, now.toISOString()]);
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
        : sameSite[0] ? `No feed found for this article. From this site you follow ${clean(bare(sameSite[0].url), 200)}. sources.txt is unchanged.`
        : "No feed found, so this blog could not be followed. sources.txt is unchanged.",
      ...(page && !page.text && saved.unread ? ["Curio could not read the page and saved the link."] : []),
    ];
  } finally {
    db.close();
  }
}
