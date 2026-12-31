import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { editionDates, freeze, loadEdition, localDate, missingWriteUps, saveWriteUps } from "../src/edition.ts";
import { candidates, rank } from "../src/rank.ts";
import { parseRules } from "../src/rules.ts";
import { UserError } from "../src/types.ts";

const zone = process.env.TZ ?? "UTC"; // what bun test uses; once TZ is deleted, Bun ignores later changes
afterAll(() => void (process.env.TZ = zone));
process.env.TZ = "Europe/Brussels"; // an hour ahead of UTC, so a day that is counted in UTC fails here

const db = () => openDb(mkdtempSync(join(tmpdir(), "curio-ed-")));
const add = (d: ReturnType<typeof db>, id: string, seen: string, title = id, src = "a.example") =>
  d.run("insert into items (id, url, source_url, source_name, title, teaser, text, kind, minutes, published_at, first_seen_at) values (?,?,?,?,?,?,?,?,?,?,?)", [id, `https://${src}/${id}`, `https://${src}/feed`, src, title, "", Array(50).fill("word").join(" "), "article", null, seen, seen]);
const rules = parseRules("want: rust\n", "r");
const at = (s: string) => new Date(s);

describe("localDate", () => {
  test("is the local calendar day, not UTC", () => {
    expect(localDate(new Date(2026, 11, 30, 0, 30))).toBe("2026-12-30");
    expect(localDate(new Date(2026, 11, 29, 23, 59))).toBe("2026-12-29");
    expect(localDate(new Date("2026-12-29T23:30:00Z"))).toBe("2026-12-30");
  });
});

describe("freeze", () => {
  test("first run freezes, second run with different items changes nothing", () => {
    const d = db();
    const now = at("2026-12-30T05:30:00Z");
    for (const i of ["a", "b", "c", "d"]) add(d, i, "2026-12-30T05:00:00Z", i === "a" ? "Rust news" : i);
    const date = localDate(now);
    freeze(d, date, rank(candidates(d, now), rules, now), now);
    const first = loadEdition(d, date)!;
    expect(first.picks.map((p) => p.item.id)).toEqual(["a", "b", "c"]);
    expect(first.picks[0]!.why).toBe('You asked for "rust"');
    expect(first.picks[1]!.why).toBe("One of 4 new from a.example");
    expect(first.leftOut).toBe(1);

    add(d, "z", "2026-12-30T09:00:00Z", "Rust everywhere");
    const later = at("2026-12-30T09:30:00Z");
    freeze(d, date, rank(candidates(d, later), rules, later), later);
    expect(loadEdition(d, date)).toEqual(first);
  });
  test("fresh re-picks; an empty day still freezes", () => {
    const d = db();
    const now = at("2026-12-30T05:30:00Z");
    freeze(d, "2026-12-30", [], now);
    expect(loadEdition(d, "2026-12-30")).toMatchObject({ picks: [], leftOut: 0, writeUps: "ok" });
    add(d, "a", "2026-12-30T05:00:00Z");
    freeze(d, "2026-12-30", rank(candidates(d, now), rules, now), now);
    expect(loadEdition(d, "2026-12-30")!.picks).toHaveLength(0);
    const later = at("2026-12-30T11:30:00Z");
    add(d, "b", "2026-12-30T11:00:00Z");
    expect(candidates(d, later).map((i) => i.id)).toEqual(["a"]);
    freeze(d, "2026-12-30", rank(candidates(d, later, undefined, true), rules, later), later, true);
    expect(loadEdition(d, "2026-12-30")!.picks).toHaveLength(2);
  });
  test("a rerun of candidates after the freeze gives the frozen set; the next day starts after it", () => {
    const d = db();
    const t1 = at("2026-12-30T05:30:00Z");
    add(d, "a", "2026-12-30T05:00:00Z");
    freeze(d, "2026-12-30", rank(candidates(d, t1), rules, t1), t1);
    add(d, "late", "2026-12-30T11:30:00Z");
    const noon = at("2026-12-30T11:45:00Z");
    expect(candidates(d, noon).map((i) => i.id)).toEqual(["a"]);
    const next = at("2026-12-31T05:30:00Z");
    expect(candidates(d, next).map((i) => i.id)).toEqual(["late"]);
  });
});

describe("days away", () => {
  test("after a week, since the last edition means everything seen since it, newest first", () => {
    const d = db();
    const t0 = at("2026-12-20T05:30:00Z");
    add(d, "old", "2026-12-20T04:00:00Z");
    freeze(d, "2026-12-20", rank(candidates(d, t0), rules, t0), t0);
    for (let i = 0; i < 15; i++) add(d, `w${i}`, new Date(Date.parse("2026-12-21T06:00:00Z") + i * 8 * 3600e3).toISOString());
    const back = at("2026-12-30T05:30:00Z");
    const got = candidates(d, back);
    expect(got).toHaveLength(15);
    expect(got.map((i) => i.id)).not.toContain("old");
    expect(got[0]!.id).toBe("w14");
    const verdicts = rank(got, rules, back);
    expect(verdicts.filter((v) => v.outcome === "picked")).toHaveLength(8);
    freeze(d, "2026-12-30", verdicts, back);
    expect(loadEdition(d, "2026-12-30")!.leftOut).toBe(7);
    expect(editionDates(d)).toEqual(["2026-12-30", "2026-12-20"]);
  });
});

describe("write-ups", () => {
  const setup = () => {
    const d = db();
    const now = at("2026-12-30T05:30:00Z");
    for (const i of ["a", "b", "c"]) add(d, i, "2026-12-30T05:00:00Z");
    freeze(d, "2026-12-30", rank(candidates(d, now), rules, now), now);
    return d;
  };
  test("pending, then ok once every pick has one; unknown ids are ignored", () => {
    const d = setup();
    expect(loadEdition(d, "2026-12-30")!.writeUps).toBe("pending");
    expect(missingWriteUps(d, "2026-12-30")).toHaveLength(3);
    saveWriteUps(d, "2026-12-30", [{ itemId: "a", inShort: "A", takeaways: ["x"] }, { itemId: "nope", inShort: "?", takeaways: [] }], "b and c failed");
    let e = loadEdition(d, "2026-12-30")!;
    expect(e.writeUps).toBe("pending");
    expect(e.writeUpNote).toBe("b and c failed");
    expect(e.picks.find((p) => p.item.id === "a")!.writeUp).toEqual({ itemId: "a", inShort: "A", takeaways: ["x"] });
    expect(missingWriteUps(d, "2026-12-30").map((i) => i.id)).toEqual(["b", "c"]);
    saveWriteUps(d, "2026-12-30", ["b", "c"].map((itemId) => ({ itemId, inShort: itemId, takeaways: [] })), null);
    e = loadEdition(d, "2026-12-30")!;
    expect(e.writeUps).toBe("ok");
    expect(e.writeUpNote).toBeNull();
    expect(missingWriteUps(d, "2026-12-30")).toEqual([]);
  });
  test("three runs a day at most, then teasers only", () => {
    const d = setup();
    for (let i = 0; i < 3; i++) saveWriteUps(d, "2026-12-30", [], "model down");
    expect(loadEdition(d, "2026-12-30")!.writeUps).toBe("teasers only");
    expect(missingWriteUps(d, "2026-12-30")).toEqual([]);
  });
  test("no edition: load is null, save is a UserError", () => {
    const d = db();
    expect(loadEdition(d, "2026-01-01")).toBeNull();
    expect(missingWriteUps(d, "2026-01-01")).toEqual([]);
    expect(() => saveWriteUps(d, "2026-01-01", [], null)).toThrow(UserError);
  });
  test("failed sources come from the sources table", () => {
    const d = setup();
    d.run("insert into sources (url, name, last_error) values ('https://x.example/f', 'X', 'HTTP 503'), ('https://y.example/f', null, null)");
    expect(loadEdition(d, "2026-12-30")!.failedSources).toEqual([{ name: "X", reason: "HTTP 503" }]);
  });
  test("a feed whose host was too busy is named until it answers, and is not a failure", () => {
    const d = setup();
    const built = loadEdition(d, "2026-12-30")!.builtAt;
    const at = (minutes: number) => new Date(Date.parse(built) + minutes * 60_000).toISOString();
    const add = d.query("insert into sources (url, name, last_ok_at, rest_until) values (?, ?, ?, ?)");
    add.run("https://v.example/1", "Busy", at(-600), at(30));
    add.run("https://v.example/2", "Read before the host got busy", built, at(30));
    add.run("https://v.example/3", "Busy yesterday", built, at(-900));
    const e = loadEdition(d, "2026-12-30")!;
    expect(e.busySources).toEqual(["Busy"]);
    expect(e.failedSources).toEqual([]);
    d.run("update sources set last_ok_at = ? where name = 'Busy'", [at(360)]);
    expect(loadEdition(d, "2026-12-30")!.busySources).toEqual([]);
  });
});

describe("write-ups for items that cannot get one", () => {
  test("a thin pick and an episode never keep the day pending", () => {
    const d = db();
    const now = at("2026-12-30T05:30:00Z");
    add(d, "t", "2026-12-30T05:00:00Z");
    d.run("update items set text = 'too short'");
    freeze(d, "2026-12-30", rank(candidates(d, now), rules, now), now);
    expect(missingWriteUps(d, "2026-12-30")).toEqual([]);
    expect(loadEdition(d, "2026-12-30")!.writeUps).toBe("ok");
  });
});

describe("the summary of the day and what was left out", () => {
  const now = at("2026-12-30T05:30:00Z");
  const date = "2026-12-30";
  const takes = (...ids: string[]) => ids.map((id) => ({ id, take: "Why." }));

  test("groups set the order on the page and keep the lead first; a later run without one keeps the last", () => {
    const d = db();
    for (const i of ["a", "b", "c", "d", "e"]) add(d, i, "2026-12-30T05:00:00Z", i, `${i}.example`);
    freeze(d, date, rank(candidates(d, now), rules, now), now);
    const picks = () => loadEdition(d, date)!.picks.map((p) => `${p.position}${p.item.id}`);
    expect(picks()).toEqual(["1a", "2b", "3c"]);
    const day = { headline: "H", throughline: "T", groups: [{ label: "L", takes: takes("c") }] };
    saveWriteUps(d, date, [], null, day);
    expect(picks()).toEqual(["1a", "2c", "3b"]);
    saveWriteUps(d, date, [], "timed out");
    expect(loadEdition(d, date)!.day).toEqual(day);
  });

  test("what missed the page: the nearest first, never a muted one, and gone after a re-pick", () => {
    const d = db();
    const strict = parseRules("cap: 1\nmute: crypto\n", "r");
    for (const i of ["a", "b", "c"]) add(d, i, "2026-12-30T05:00:00Z", i, "busy.example");
    add(d, "other", "2026-12-30T04:00:00Z", "other", "other.example");
    add(d, "coin", "2026-12-30T05:00:00Z", "crypto again");
    freeze(d, date, rank(candidates(d, now), strict, now), now);
    const e = loadEdition(d, date)!;
    expect(e.missed.map((i) => i.id)).toEqual(["b", "other", "c"]);
    expect(e.leftOut).toBe(4);
    freeze(d, date, [], now, true);
    expect(loadEdition(d, date)!.missed).toEqual([]);
  });

  test("a database from before opens with its pages as they were", () => {
    const dir = mkdtempSync(join(tmpdir(), "curio-ed-"));
    const old = openDb(dir);
    freeze(old, date, [], now);
    old.run("alter table editions drop column day_json");
    old.run("drop table missed");
    old.close();
    expect(loadEdition(openDb(dir), date)).toMatchObject({ day: null, missed: [] });
  });
});
