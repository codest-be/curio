import { describe, expect, test } from "bun:test";
import { openDb } from "../src/db.ts";
import { rank, candidates } from "../src/rank.ts";
import { parseRules } from "../src/rules.ts";
import type { Item } from "../src/types.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NOW = new Date("2026-12-30T05:30:00Z");
const items: Item[] = await Bun.file(join(import.meta.dir, "fixtures/golden/items.json")).json();
const rulesText = await Bun.file(join(import.meta.dir, "fixtures/golden/rules.txt")).text();
const ids = (vs: { item: Item }[]) => vs.map((v) => v.item.id);

describe("golden: 60 items", () => {
  const verdicts = rank(items, parseRules(rulesText, "rules.txt"), NOW);
  const by = (outcome: string) => verdicts.filter((v) => v.outcome === outcome);

  test("exact picks, in order", () => {
    expect(ids(by("picked"))).toEqual(["g05", "g01", "g13", "g25", "g21", "g20", "g03", "g27", "g55", "g36"]);
  });
  test("every item gets exactly one verdict", () => {
    expect(verdicts).toHaveLength(60);
    expect(new Set(ids(verdicts)).size).toBe(60);
    expect(verdicts.slice(0, 10).every((v) => v.outcome === "picked")).toBe(true);
  });
  test("mute beats want, by word and by source", () => {
    expect(by("muted").map((v) => v.item.id).sort()).toEqual(
      ["g28", "g31", "g32", "g35", "g40", "g15", ...["g41", "g42", "g43", "g44", "g45", "g46", "g47", "g48", "g49", "g50"]].sort(),
    );
    expect(verdicts.find((v) => v.item.id === "g44")!.rule!.raw).toBe("mute source: sport.example/news");
  });
  test("whole words only: Rustic, Trust, Cryptography, économiques are not matched", () => {
    for (const id of ["g02", "g09", "g33", "g22"]) expect(verdicts.find((v) => v.item.id === id)!.rule).toBeNull();
    expect(verdicts.find((v) => v.item.id === "g33")!.outcome).not.toBe("muted");
  });
  test("two per source come first, and only free places go to a third", () => {
    const at = (source: string, n: number, hours: number): Item[] => Array.from({ length: n }, (_, i) => ({ ...items[0]!, id: `${source}${i}`, title: source, teaser: "", sourceUrl: source, publishedAt: new Date(NOW.getTime() - (hours + i) * 3600e3).toISOString() }));
    const picked = (list: Item[]) => ids(rank(list, { cap: 5, rules: [] }, NOW).filter((v) => v.outcome === "picked"));
    expect(picked([...at("loud", 8, 0), ...at("b", 2, 20), ...at("c", 2, 30)])).toEqual(["loud0", "loud1", "b0", "b1", "c0"]);
    expect(picked(at("loud", 10, 0))).toEqual(["loud0", "loud1", "loud2", "loud3", "loud4"]);
    expect(verdicts.find((v) => v.item.id === "g11")!.outcome).toBe("enough from this source");
  });
  test("a want match adds 50 and ties on the floor go to the newer item", () => {
    const g03 = verdicts.find((v) => v.item.id === "g03")!;
    expect(g03.score).toBeCloseTo(85, 6);
    expect(g03.rule!.raw).toBe("want: rust");
    expect(["g27", "g55"].map((id) => verdicts.find((v) => v.item.id === id)!.outcome)).toEqual(["picked", "picked"]);
  });
  test("never more than 12, whatever cap says", () => {
    expect(rank(items, { cap: 12, rules: [] }, NOW).filter((v) => v.outcome === "picked").length).toBeLessThanOrEqual(12);
  });
});

describe("pick count formula", () => {
  const mk = (n: number): Item[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `i${i}`, url: `https://s${i % 20}.example/${i}`, sourceUrl: `https://s${i % 20}.example/feed`, sourceName: "S", title: `t${i}`, teaser: "", text: "",
      kind: "article" as const, minutes: null, publishedAt: new Date(NOW.getTime() - i * 3600e3).toISOString(), firstSeenAt: "2026-12-30T00:00:00Z",
    }));
  const picks = (n: number, cap = 10) => rank(mk(n), { cap, rules: [] }, NOW).filter((v) => v.outcome === "picked").length;
  test("min(cap, max(3, ceil(n/2)), n), never padded", () => {
    expect([0, 1, 2, 3, 5, 6, 7, 19, 20, 21, 40].map((n) => picks(n))).toEqual([0, 1, 2, 3, 3, 3, 4, 10, 10, 10, 10]);
    expect(picks(40, 3)).toBe(3);
  });
  test("newer wins on equal scores and the order is deterministic", () => {
    const old = mk(2).map((i, k) => ({ ...i, publishedAt: new Date(NOW.getTime() - (400 + k) * 3600e3).toISOString() }));
    expect(ids(rank(old, { cap: 10, rules: [] }, NOW))).toEqual(["i0", "i1"]);
  });
  test("bad or future dates do not break scoring", () => {
    const [a] = mk(1);
    const v = rank([{ ...a!, publishedAt: "garbage" }, { ...a!, id: "f", publishedAt: "2099-01-01T00:00:00Z", firstSeenAt: "also bad" }], { cap: 10, rules: [] }, NOW);
    expect(v.every((x) => Number.isFinite(x.score))).toBe(true);
    expect(v.find((x) => x.item.id === "f")!.score).toBe(100);
  });
});

describe("candidates", () => {
  const seed = (rows: { id: string; src: string; seen: string }[]) => {
    const db = openDb(mkdtempSync(join(tmpdir(), "curio-rank-")));
    for (const r of rows)
      db.run("insert into items (id, url, source_url, source_name, title, teaser, text, kind, minutes, published_at, first_seen_at) values (?,?,?,?,?,?,?,?,?,?,?)", [r.id, `https://${r.src}/${r.id}`, `https://${r.src}/feed`, r.src, r.id, "", "", "article", null, r.seen, r.seen]);
    return db;
  };
  test("an old item a rule asks for is picked over any number of newer ones", () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: `item ${i}`, src: `s${i % 90}.example`, seen: new Date(NOW.getTime() - i * 300e3).toISOString() }));
    const verdicts = rank(candidates(seed([...rows, { id: "about rust", src: "quiet.example", seen: new Date(NOW.getTime() - 30 * 3600e3).toISOString() }]), NOW), parseRules("want: rust\n", "rules.txt"), NOW);
    expect(verdicts).toHaveLength(201);
    expect(verdicts[0]).toMatchObject({ outcome: "picked", item: { id: "about rust" } });
  });
});
