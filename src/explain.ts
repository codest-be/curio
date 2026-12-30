import type { Database } from "bun:sqlite";
import { candidates, rank } from "./rank.ts";
import { matchesSource, sourceKey } from "./rules.ts";
import { clean } from "./workflow.ts";
import { UserError, type Item, type Rules, type Verdict } from "./types.ts";

const MAX_MATCHES = 20;

function suggest(v: Verdict): string | null {
  if (v.outcome === "muted") return null;
  const word = (v.item.title.match(/[\p{L}\p{N}]{4,}/gu) ?? []).reduce((a, w) => (w.length > a.length ? w : a), "");
  if (!word) return null;
  return `${v.outcome === "picked" ? "mute" : "want"}: ${word.toLowerCase()}`;
}

export function explain(db: Database, rules: Rules, query: string, now: Date, current?: Set<string>): { matches: Verdict[]; suggestion: string | null } {
  const q = query.trim();
  if (!q) throw new UserError("explain needs an id, a title word, a source or an address.");
  const lower = q.toLowerCase();
  const key = sourceKey(q);
  const hit = (i: Item) =>
    i.id.startsWith(lower) || i.title.toLowerCase().includes(lower) || i.sourceName.toLowerCase().includes(lower) || (key !== "" && !/\s/.test(key) && matchesSource(key, i));

  const found = rank(candidates(db, now, current), rules, now).filter((v) => hit(v.item)).slice(0, MAX_MATCHES);
  if (!found.length)
    throw new UserError(`Nothing matches "${clean(q)}".`, "explain looks at items first seen since the last edition. Try an id prefix, a title word, a source name or an address.");
  const cleaned = found.map((v) => ({ ...v, item: { ...v.item, title: clean(v.item.title) } }));
  return { matches: cleaned, suggestion: found.length === 1 ? suggest(found[0]!) : null };
}
