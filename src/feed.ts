import { XMLParser } from "fast-xml-parser";
import { UserError, type Item } from "./types.ts";

export type FeedEntry = {
  url: string;
  title: string;
  teaser: string;
  text: string;
  kind: Item["kind"];
  minutes: number | null;
  transcriptUrl: string | null;
  audioUrl: string | null;
  publishedAt: string | null;
};

export const MAX_TEXT = 20_000;
const MAX_MARKUP = 200_000;
const MAX_TAGS = 1_000_000; // each one costs about 400 bytes of memory
const MAX_ENTRIES = 200; // the newest ones; chooseEntries keeps at most 50
const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  copy: "©", eacute: "é", egrave: "è", agrave: "à", uuml: "ü", ouml: "ö", auml: "ä", ccedil: "ç", middot: "·", bull: "•", euro: "€", laquo: "«", raquo: "»",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1]!.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const CLOSER = { script: /<\/script\s*>/gi, style: /<\/style\s*>/gi };

/** Drops script and style blocks in one pass; an opener with no closer drops the rest. */
function stripBlocks(s: string): string {
  let out = "";
  let at = 0;
  for (const m of s.matchAll(/<(script|style)\b/gi)) {
    if (m.index < at) continue;
    out += s.slice(at, m.index) + " ";
    const closer = CLOSER[m[1]!.toLowerCase() as "script" | "style"];
    closer.lastIndex = m.index;
    const end = closer.exec(s);
    at = end ? end.index + end[0].length : s.length;
  }
  return out + s.slice(at);
}

const tidy = (s: string) =>
  decodeEntities(s)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n[ \n]*/g, "\n")
    .trim();

/** Markup to plain text; paragraphs stay as line breaks. */
export const htmlToText = (markup: string): string =>
  tidy(
    stripBlocks(markup.slice(0, MAX_MARKUP))
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/blockquote)\b[^<>]*>/gi, "\n")
      .replace(/<[^<>]*>/g, ""),
  );

export const oneLine = (s: string) => htmlToText(s).replace(/\s+/g, " ");

/** A title is text that may hold a little markup, so "Vec<T>" and "a < b" stay whole. */
const titleText = (s: string) => tidy(s.slice(0, MAX_MARKUP).replace(/<\/?(br|div|h[1-6]|li|p)(\s[^<>]*)?\/?>/gi, " ").replace(/<\/?(a|abbr|b|cite|code|del|em|font|i|img|ins|mark|q|s|small|span|strong|sub|sup|u)(\s[^<>]*)?\/?>/gi, "")).replace(/\s+/g, " ");

export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max).replace(/\s+\S*$/, "");
  return (cut || s.slice(0, max)) + "…";
}

export function parseDate(raw: string | null | undefined): string | null {
  let s = (raw ?? "").trim();
  if (!s) return null;
  if (/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(s)) s = s.replace(" ", "T") + "Z"; // no zone: say UTC, not the machine's
  let t = Date.parse(s);
  if (Number.isNaN(t)) t = Date.parse(s.replace(/^[A-Za-z]{3,9},?\s*/, "")); // a wrong or odd weekday
  if (Number.isNaN(t)) t = Date.parse(s.replace(/\s+[A-Z]{3,5}$/, " GMT")); // an unknown zone name
  if (Number.isNaN(t) || t < Date.UTC(1990, 0, 1) || t > Date.UTC(2200, 0, 1)) return null;
  return new Date(t).toISOString();
}

/** Bytes to text, by the byte-order mark, the XML declaration, the Content-Type charset, else UTF-8. */
export function decodeFeed(bytes: Uint8Array, contentType?: string | null): string {
  let label = "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) label = "utf-16le";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) label = "utf-16be";
  else if (!(bytes[0] === 0xef && bytes[1] === 0xbb)) {
    const head = Buffer.from(bytes.subarray(0, 200)).toString("latin1");
    label = head.match(/<\?xml[^>]*encoding\s*=\s*["']([\w.:-]+)["']/i)?.[1] ?? contentType?.match(/charset\s*=\s*["']?([\w.:-]+)/i)?.[1] ?? "utf-8";
  }
  let text: string;
  try {
    text = new TextDecoder(label as "utf-8").decode(bytes);
  } catch {
    text = new TextDecoder("utf-8").decode(bytes);
  }
  return text;
}

type Node = any; // parsed XML is whatever the publisher sent; every read below goes through flat() or arr()

const arr = (v: Node): Node[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

/** All the text inside a node, attributes left out. */
function flat(v: Node): string {
  if (v === undefined || v === null) return "";
  if (typeof v !== "object") return String(v);
  if (Array.isArray(v)) return flat(v[0]);
  return Object.entries(v).filter(([k]) => !k.startsWith("@_")).map(([, x]) => (Array.isArray(x) ? x.map(flat).join(" ") : flat(x))).join(" ");
}

const first = (n: Node, ...keys: string[]): string => {
  for (const k of keys) {
    const s = flat(n?.[k]).trim();
    if (s) return s;
  }
  return "";
};

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  parseAttributeValue: false,
  htmlEntities: true,
  processEntities: { enabled: true, maxTotalExpansions: 1_000_000, maxExpandedLength: 5_000_000 },
  isArray: (name) => ["item", "entry", "link", "enclosure"].includes(name),
});

function resolve(href: string, base: string): string | null {
  try {
    const u = new URL(href.trim(), base);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

const recordingOf = (n: Node): string | undefined => arr(n.enclosure).find((e) => e?.["@_url"] && /^(audio|video)\//i.test(e["@_type"] ?? ""))?.["@_url"];

/** `taken` holds the show's own page and the links of earlier items: some podcasts give every episode the same one. */
function linkOf(n: Node, base: string, taken: Set<string>): string | null {
  const links = arr(n.link).map((l) => (typeof l === "object" ? { href: l["@_href"] ?? flat(l), rel: l["@_rel"] ?? "alternate", type: l["@_type"] ?? "" } : { href: String(l), rel: "alternate", type: "" }));
  const pick = links.find((l) => l.rel === "alternate" && /html/.test(l.type)) ?? links.find((l) => l.rel === "alternate" && l.href);
  const guid = n.guid && n.guid["@_isPermaLink"] !== "false" ? flat(n.guid).trim() : "";
  const found = [pick?.href, /^https?:/i.test(guid) && guid, first(n, "id"), recordingOf(n)].map((c) => (c ? resolve(c, base) : null)).filter((u) => u !== null);
  const link = found.find((u) => !taken.has(u)) ?? found[0] ?? null;
  if (link) taken.add(link);
  return link;
}

const FORMATS = [/vtt/i, /srt|subrip/i, /json/i, /html/i, /plain/i];

function transcriptOf(n: Node, base: string): string | null {
  const rank = (t: Node) => FORMATS.findIndex((f) => f.test(t["@_type"] ?? ""));
  const offered = arr(n["podcast:transcript"]).filter((t) => t?.["@_url"] && rank(t) >= 0);
  offered.sort((a, b) => rank(a) - rank(b));
  return offered[0] ? resolve(offered[0]["@_url"], base) : null;
}

export const readingMinutes = (words: number) => Math.ceil(words / 230);

function minutesFrom(duration: string): number | null {
  const m = duration.trim().match(/^(?:(\d+):)?(?:(\d+):)?(\d+)$/);
  if (!m) return null;
  const parts = duration.trim().split(":").map(Number);
  const secs = parts.reduce((a, p) => a * 60 + p, 0);
  return secs >= 30 ? Math.max(1, Math.round(secs / 60)) : null;
}

const dateOf = (n: Node) => parseDate(first(n, "pubDate", "published", "dc:date", "updated", "dcterms:modified", "date"));

function entry(n: Node, feedUrl: string, taken: Set<string>): FeedEntry | null {
  const url = linkOf(n, feedUrl, taken);
  if (!url || /^https?:\/\/(www\.)?youtube\.com\/shorts\//i.test(url)) return null;
  const group = n["media:group"] ?? {};
  const body = first(n, "content:encoded", "content") || first(n, "description", "summary", "itunes:summary", "media:description") || first(group, "media:description");
  const summary = first(n, "description", "summary", "itunes:summary", "media:description") || first(group, "media:description");
  const text = htmlToText(body).slice(0, MAX_TEXT);
  let title = clip(titleText(first(n, "title") || first(group, "media:title")), 300);
  const teaser = clip(oneLine(summary || text), 300);
  if (!title) title = clip(oneLine(text), 80);
  if (!title) return null;
  const host = new URL(url).hostname.replace(/^www\./, "");
  const words = text.split(/\s+/).filter(Boolean).length;
  // a newsletter with a voice-over also has an enclosure, but no duration and a full text
  const audio = n["itunes:duration"] !== undefined || (words < 200 && recordingOf(n) !== undefined);
  const kind: Item["kind"] = n["yt:videoId"] !== undefined || host === "youtube.com" || host === "youtu.be" ? "video" : audio ? "episode" : "article";
  const minutes = kind === "episode" ? minutesFrom(first(n, "itunes:duration")) : kind === "article" && words >= 200 ? readingMinutes(words) : null;
  const recording = kind === "episode" ? recordingOf(n) : undefined;
  return { url, title, teaser, text, kind, minutes, transcriptUrl: transcriptOf(n, feedUrl), audioUrl: recording ? resolve(recording, feedUrl) : null, publishedAt: dateOf(n) };
}

/** The parser loses the order of text and tags inside xhtml, so hand it over as markup. One pass: an opener with no closer ends it for that tag. */
function xhtmlAsMarkup(xml: string): string {
  const opener = /<((?:\w+:)?(?:content|summary|title))\b([^<>]*)>/g;
  const unclosed = new Set<string>();
  let out = "";
  let at = 0;
  for (let m; (m = opener.exec(xml)); ) {
    const [tag, name = "", attributes = ""] = m;
    if (unclosed.has(name) || !/\btype\s?=\s?["']xhtml["']/.test(attributes)) continue;
    const from = m.index + tag.length;
    const end = xml.indexOf(`</${name}>`, from);
    if (end < 0) {
      unclosed.add(name);
      continue;
    }
    out += `${xml.slice(at, from)}<![CDATA[${xml.slice(from, end)}]]>`;
    at = opener.lastIndex = end;
  }
  return out + xml.slice(at);
}

/** RSS 2.0, Atom, RSS 1.0 (RDF), podcast and YouTube feeds. A page that is not a feed is a UserError. */
export function parseFeed(xml: string, feedUrl: string): { name: string; items: FeedEntry[] } {
  let doc: Node;
  let tags = 0;
  for (let at = xml.indexOf("<"); at >= 0; at = xml.indexOf("<", at + 1)) if (++tags > MAX_TAGS) throw new UserError(`${feedUrl} has over ${MAX_TAGS} tags, too many for a real feed`, "Look for another feed of this site with: curio find <site>");
  try {
    // eslint-disable-next-line no-control-regex
    doc = parser.parse(xhtmlAsMarkup(xml.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")));
  } catch (e) {
    throw new UserError(`${feedUrl} is not readable as a feed: ${(e as Error).message}`, "Open the address in a browser; if it shows a page, run `curio find <site>` to look for its feed.");
  }
  const rdf = doc?.["rdf:RDF"];
  const root = doc?.rss?.channel ? doc.rss.channel : doc?.feed ? doc.feed : rdf ? { ...rdf.channel, item: rdf.item } : null;
  const channel = Array.isArray(root) ? root[0] : root;
  if (!channel || typeof channel !== "object") {
    throw new UserError(`${feedUrl} is not a feed: no RSS, Atom or RDF root found`, "Open the address in a browser; if it shows a page, run `curio find <site>` to look for its feed.");
  }
  if (!/<\/(rss|feed|rdf:rdf)\s*>/i.test(xml)) throw new UserError(`${feedUrl} ends before the feed does: it was cut off`, "Try again later; if it keeps happening, the feed is broken on their side.");
  let raw = arr(channel.item ?? channel.entry);
  if (raw.length > MAX_ENTRIES) {
    const dated = raw.map((n) => ({ n, date: (n && typeof n === "object" && dateOf(n)) || "" }));
    raw = dated.sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_ENTRIES).map((d) => d.n);
  }
  const taken = new Set(arr(channel.link).map((l) => resolve(l?.["@_href"] ?? flat(l), feedUrl)).filter((u) => u !== null));
  const items: FeedEntry[] = [];
  for (const n of raw) {
    if (n && typeof n === "object") {
      const e = entry(n, feedUrl, taken);
      if (e) items.push(e);
    }
  }
  return { name: clip(oneLine(first(channel, "title")), 80), items };
}
