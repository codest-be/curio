import type { Database } from "bun:sqlite";
import { toItem } from "./edition.ts";
import { candidates, rank } from "./rank.ts";
import { matchesSource, sourceKey } from "./rules.ts";
import { clean } from "./workflow.ts";
import { UserError, type Item, type Rules, type Verdict } from "./types.ts";

const MAX_MATCHES = 20;

function suggest(v: Verdict): string | null {
  if (v.outcome === "muted" || v.outcome === "saved by you") return null;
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

  let found = rank(candidates(db, now, current), rules, now).filter((v) => hit(v.item)).slice(0, MAX_MATCHES);
  if (!found.length) {
    const byHand = db.query("select * from items where by_hand is not null order by first_seen_at desc").all().map((r) => toItem(r as Record<string, any>));
    found = byHand.filter(hit).slice(0, MAX_MATCHES).map((item) => ({ item, score: 0, rule: null, outcome: "saved by you" }));
  }
  if (!found.length) return { matches: [], suggestion: null }; // the command says so, in text or in JSON
  const cleaned = found.map((v) => ({ ...v, item: { ...v.item, title: clean(v.item.title) } }));
  return { matches: cleaned, suggestion: found.length === 1 ? suggest(found[0]!) : null };
}
