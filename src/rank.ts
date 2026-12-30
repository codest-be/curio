import type { Database } from "bun:sqlite";
import { localDate, windowItems } from "./edition.ts";
import { matches } from "./rules.ts";
import type { Item, Rule, Rules, Verdict } from "./types.ts";

const PER_SOURCE_FIRST = 2;
const PER_SOURCE_WANTED = 4;

// Publish time, else first seen; a bad or future date counts as now, a missing one as long ago.
export function when(item: Item, now: Date): number {
  for (const s of [item.publishedAt, item.firstSeenAt]) {
    const t = s ? Date.parse(s) : NaN;
    if (!Number.isNaN(t)) return Math.min(t, now.getTime());
  }
  return 0;
}

const newestFirst = (now: Date) => (a: Item, b: Item) => when(b, now) - when(a, now) || (a.id < b.id ? -1 : 1);

// `current` is the sources in sources.txt now: a removed source keeps its items in the database but is no longer picked from.
export const candidates = (db: Database, now: Date, current?: Set<string>, fresh = false): Item[] =>
  windowItems(db, localDate(now), now, fresh).filter((i) => !current || current.has(i.sourceUrl)).sort(newestFirst(now));

export function rank(items: Item[], rules: Rules, now: Date): Verdict[] {
  const scored = items.map((item) => {
    const mute = rules.rules.find((r) => r.kind !== "want" && matches(r, item)) ?? null;
    const want = rules.rules.find((r) => r.kind === "want" && matches(r, item)) ?? null;
    const age = Math.max(0, (now.getTime() - when(item, now)) / 36e5);
    const score = 100 * Math.max(0.35, 0.5 ** (age / 48)) + (want ? 50 : 0);
    return { item, score, rule: (mute ?? want) as Rule | null, muted: mute !== null };
  });
  const order = (a: { item: Item; score: number }, b: { item: Item; score: number }) => b.score - a.score || newestFirst(now)(a.item, b.item);
  const sorted = scored.filter((s) => !s.muted).sort(order);

  const perSource = new Map<string, number>();
  const first: typeof sorted = [];
  const extra: typeof sorted = [];
  for (const s of sorted) {
    const n = (perSource.get(s.item.sourceUrl) ?? 0) + 1;
    perSource.set(s.item.sourceUrl, n);
    (n > (s.rule ? PER_SOURCE_WANTED : PER_SOURCE_FIRST) ? extra : first).push(s);
  }
  const picks = Math.min(rules.cap, Math.max(3, Math.ceil(sorted.length / 2)), sorted.length);
  const out: Verdict[] = scored.filter((s) => s.muted).map((s) => ({ item: s.item, score: s.score, rule: s.rule, outcome: "muted" }));
  [...first, ...extra].forEach((s, i) =>
    out.push({ item: s.item, score: s.score, rule: s.rule, outcome: i < picks ? "picked" : i < first.length ? "over the cap" : "enough from this source" }));
  const picked = out.filter((v) => v.outcome === "picked");
  const rest = out.filter((v) => v.outcome !== "picked").sort(order);
  return [...picked, ...rest];
}
