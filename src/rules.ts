import { UserError, type Item, type Rule, type Rules, type Source } from "./types.ts";

export const DEFAULT_CAP = 10;
export const MAX_CAP = 12;

const FORMS: [string, string][] = [
  ["cap: <1 to 12>", `most picks a day, default ${DEFAULT_CAP}`],
  ["want: <words>", "items with these whole words in title or teaser score +50"],
  ["mute: <words>", "items with these whole words are left out; beats want"],
  ["mute source: <address>", "everything from a feed or site, such as example.com/news"],
];
const SOURCE_FORMS: [string, string][] = [
  ["<feed url>  # optional label", "one feed per line"],
  ["allow host: <host>", "let feeds on this host be private or local"],
];

const forms = (list: [string, string][]) => list.map(([f, m]) => `  ${f}   ${m}`).join("\n");
const LETTER = "[\\p{L}\\p{N}\\p{M}]";

function bad(file: string, line: number, raw: string, what: string, list = FORMS): never {
  throw new UserError(`${file} line ${line}: ${what}\n  ${raw}`, `Valid lines (# starts a comment line):\n${forms(list)}`);
}

const lines = (text: string) => text.split(/\r?\n/).map((raw, i) => ({ raw: raw.trim(), line: i + 1 })).filter((l) => l.raw && !l.raw.startsWith("#"));

export function parseRules(text: string, file: string): Rules {
  const out: Rules = { cap: DEFAULT_CAP, rules: [] };
  let capLine = 0;
  for (const { raw, line } of lines(text)) {
    const colon = raw.indexOf(":");
    const key = (colon < 0 ? raw : raw.slice(0, colon)).toLowerCase().replace(/\s+/g, " ").trim();
    const value = colon < 0 ? "" : raw.slice(colon + 1).trim().replace(/\s+/g, " ").normalize("NFC");
    if (colon < 0 || !["cap", "want", "mute", "mute source"].includes(key)) bad(file, line, raw, "not a rule.");
    if (!value) bad(file, line, raw, `"${key}:" needs a value.`);
    if (key === "cap") {
      if (!/^\d+$/.test(value) || +value < 1 || +value > MAX_CAP) bad(file, line, raw, `cap must be a whole number from 1 to ${MAX_CAP}, found "${value}".`);
      if (capLine) bad(file, line, raw, `cap is already set on line ${capLine}.`);
      capLine = line;
      out.cap = +value;
    } else if (key === "mute source") {
      const source = sourceKey(value);
      if (/\s/.test(source) || !source) bad(file, line, raw, "a source is an address without spaces.");
      out.rules.push({ line, raw, kind: "mute source", source });
    } else {
      if (/[,#]/.test(value)) bad(file, line, raw, "one word or phrase per line; no commas, and comments go on their own line.");
      if (!new RegExp(LETTER, "u").test(value)) bad(file, line, raw, "needs at least one letter or digit.");
      out.rules.push({ line, raw, kind: key as "want" | "mute", words: value });
    }
  }
  return out;
}

export function parseSources(text: string, file: string): Source[] {
  const found: { url: string; label: string | null; line: number }[] = [];
  const allowed = new Set<string>();
  for (const { raw, line } of lines(text)) {
    const allow = /^allow host\s*:\s*(.*)$/i.exec(raw);
    if (allow) {
      const host = allow[1]!.trim().toLowerCase();
      if (!host || /[\s/]/.test(host)) bad(file, line, raw, "allow host needs a bare host such as 192.168.1.5 or nas.lan.", SOURCE_FORMS);
      allowed.add(host);
      continue;
    }
    const [address = "", ...rest] = raw.split(/\s+#\s*/);
    const label = rest.join(" # ").trim() || null;
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      bad(file, line, raw, "not a web address.", SOURCE_FORMS);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") bad(file, line, raw, "only http and https feeds work.", SOURCE_FORMS);
    found.push({ url: address, label, line });
  }
  const seen = new Set<string>();
  return found
    .filter((s) => !seen.has(s.url) && seen.add(s.url))
    .map((s) => {
      const u = new URL(s.url);
      return { url: s.url, label: s.label, allowPrivate: allowed.has(u.hostname.toLowerCase()) || allowed.has(u.host.toLowerCase()) };
    });
}

export function reference(): string {
  return [
    "rules.txt, one rule per line, # on its own line is a comment:",
    forms(FORMS),
    "",
    "Words match whole words, any letters (é, ï, ß), any case, in title plus teaser. Several words match as a phrase.",
    "A source address matches a feed or article address from its start, without scheme or www.",
    "sources.txt:",
    forms(SOURCE_FORMS),
    "",
    "Score = 100 * max(0.35, 0.5^(age_hours/48)) + 50 for a want match. Mute beats want.",
    "The best 2 of each source come first, 4 when a want line matches them; the rest only fill places left over.",
    "n = items left after mute; picks = min(cap, max(3, ceil(n/2)), n). Never padded.",
  ].join("\n");
}

function sourceKey(address: string): string {
  return address.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^www\./, "").split("#")[0]!.replace(/\/+$/, "");
}

const phrases = new Map<string, RegExp>();
function phrase(words: string): RegExp {
  let re = phrases.get(words);
  if (!re) {
    const body = words.split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\\/-]/g, "\\$&")).join("\\s+");
    re = new RegExp(`(?<!${LETTER})${body}(?!${LETTER})`, "iu");
    phrases.set(words, re);
  }
  return re;
}

export function matchesSource(source: string, item: Item): boolean {
  return [item.sourceUrl, item.url].some((u) => {
    const key = sourceKey(u);
    return key === source || key.startsWith(source + "/");
  });
}

export function matches(rule: Rule, item: Item): boolean {
  if (rule.kind === "mute source") return matchesSource(rule.source, item);
  return phrase(rule.words).test(`${item.title}\n${item.teaser}`.normalize("NFC"));
}

export { sourceKey };
