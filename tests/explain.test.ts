import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { explain } from "../src/explain.ts";
import { parseRules } from "../src/rules.ts";
import { UserError } from "../src/types.ts";

const NOW = new Date("2026-12-30T05:30:00Z");
const rules = parseRules("cap: 3\nwant: rust\nmute: crypto\n", "rules.txt");
const d = openDb(mkdtempSync(join(tmpdir(), "curio-ex-")));
const add = (id: string, title: string, src: string, hoursOld: number) => {
  const t = new Date(NOW.getTime() - hoursOld * 3600e3).toISOString();
  d.run("insert into items (id, url, source_url, source_name, title, teaser, text, kind, minutes, published_at, first_seen_at) values (?,?,?,?,?,?,?,?,?,?,?)", [id, `https://${src}/${id}`, `https://${src}/feed`, src, title, "", "", "article", null, t, t]);
};
add("abc123", "Rust 1.90 released", "rust.example", 2);
add("abd999", "Gardening in winter", "garden.example", 3);
add("f00d01", "Crypto prices swing", "coin.example", 1);
add("beef02", "Winter  \u202Eevil\u0007 title " + "x".repeat(100), "garden.example", 4);
add("beef03", "Quiet news", "news.example", 5);
add("beef04", "More quiet news", "news.example", 6);

describe("explain", () => {
  test("a unique id prefix names the rule line and suggests a line", () => {
    const r = explain(d, rules, "abc12", NOW);
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0]!.outcome).toBe("picked");
    expect(r.matches[0]!.rule).toMatchObject({ line: 2, raw: "want: rust" });
    expect(r.suggestion).toBe("mute: released");
  });
  test("muted item points at the mute line and has no suggestion", () => {
    const r = explain(d, rules, "crypto", NOW);
    expect(r.matches[0]).toMatchObject({ outcome: "muted" });
    expect(r.matches[0]!.rule!.line).toBe(3);
    expect(r.suggestion).toBeNull();
  });
  test("several matches are listed, with no suggestion", () => {
    const r = explain(d, rules, "WINTER", NOW);
    expect(r.matches.map((v) => v.item.id).sort()).toEqual(["abd999", "beef02"]);
    expect(r.suggestion).toBeNull();
  });
  test("by source name, source address and article address", () => {
    expect(explain(d, rules, "rust.example", NOW).matches.map((v) => v.item.id)).toEqual(["abc123"]);
    expect(explain(d, rules, "https://www.garden.example/feed", NOW).matches).toHaveLength(2);
    expect(explain(d, rules, "https://coin.example/f00d01/", NOW).matches[0]!.item.id).toBe("f00d01");
  });
  test("a left-out item suggests want", () => {
    const r = explain(d, rules, "beef04", NOW);
    expect(r.matches[0]!.outcome).not.toBe("picked");
    expect(r.suggestion).toBe("want: quiet");
  });
  test("titles are cleaned and cut to 80 characters", () => {
    const t = explain(d, rules, "beef02", NOW).matches[0]!.item.title;
    expect([...t].length).toBe(80);
    expect(t.endsWith("…")).toBe(true);
    expect(t).not.toMatch(/[\u0007\u202E]/);
  });
  test("no match and empty query are UserErrors that say what to do", () => {
    expect(() => explain(d, rules, "nothing-like-this", NOW)).toThrow(UserError);
    expect(() => explain(d, rules, "  ", NOW)).toThrow(UserError);
  });
});
