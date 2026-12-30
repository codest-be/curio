import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matches, parseRules, parseSources, reference } from "../src/rules.ts";
import { findWorkspace, readRules, readSources } from "../src/workspace.ts";
import { UserError, type Item } from "../src/types.ts";

const item = (title: string, teaser = "", url = "https://example.com/news/a", sourceUrl = "https://example.com/news/feed"): Item => ({
  id: "x", url, sourceUrl, sourceName: "X", title, teaser, text: "", kind: "article", minutes: null, publishedAt: null, firstSeenAt: "2026-01-01T00:00:00Z",
});
const hits = (words: string, title: string, teaser = "") => matches(parseRules(`want: ${words}`, "r").rules[0]!, item(title, teaser));

function failure(text: string): UserError {
  try {
    parseRules(text, "rules.txt");
  } catch (e) {
    return e as UserError;
  }
  throw new Error("expected a UserError");
}

describe("parseRules", () => {
  test("reads cap, want, mute, mute source with line numbers", () => {
    const r = parseRules("# hi\n\ncap: 8\nwant: Rust\nmute: crypto\nmute source: https://www.Example.com/news/\n", "rules.txt");
    expect(r.cap).toBe(8);
    expect(r.rules.map((x) => [x.line, x.kind])).toEqual([[4, "want"], [5, "mute"], [6, "mute source"]]);
    expect(r.rules[2]).toMatchObject({ source: "example.com/news" });
  });
  test("default cap 10 and empty file is fine", () => {
    expect(parseRules("", "rules.txt")).toEqual({ cap: 10, rules: [] });
  });
  test("a typo line names file, line, the line and the valid forms", () => {
    const e = failure("cap: 5\n\nwnat: rust\n");
    expect(e.message).toContain("rules.txt line 3");
    expect(e.message).toContain("wnat: rust");
    expect(e.hint).toContain("want: <words>");
    expect(e.hint).toContain("mute source: <address>");
  });
  test.each(["cap: 13", "cap: 0", "cap: ten", "cap: 3.5", "want:", "want: a, b", "want: rust # lang", "want: -", "mute source: a b", "rust"])(
    "rejects %p",
    (line) => expect(failure(line)).toBeInstanceOf(UserError),
  );
  test("cap twice is an error that names the first line", () => {
    expect(failure("cap: 5\ncap: 6").message).toContain("line 1");
  });
  test("keyword is case and space tolerant, so 'Mute  Source' works", () => {
    expect(parseRules("Mute  Source: a.com", "r").rules[0]).toMatchObject({ kind: "mute source", source: "a.com" });
  });
  test("reference prints the grammar from the same forms", () => {
    const text = reference();
    for (const form of ["cap: <1 to 12>", "want: <words>", "mute: <words>", "mute source: <address>", "allow host: <host>"]) expect(text).toContain(form);
  });
});

describe("whole-word matching", () => {
  test("ASCII whole words only", () => {
    expect(hits("rust", "Rust 1.90")).toBe(true);
    expect(hits("rust", "Rustic bread")).toBe(false);
    expect(hits("rust", "Trust and open source")).toBe(false);
    expect(hits("rust", "Rust's borrow checker")).toBe(true);
    expect(hits("rust", "x", "a note about RUST.")).toBe(true);
  });
  test("accented letters count as letters (French and Dutch)", () => {
    expect(hits("économie", "L'économie française")).toBe(true);
    expect(hits("économie", "Économie verte")).toBe(true);
    expect(hits("économie", "Les économiques de la semaine")).toBe(false);
    expect(hits("café", "Le café du coin")).toBe(true);
    expect(hits("café", "Cafés de Paris")).toBe(false);
    expect(hits("ruimte", "Leuven: ruimtevaart")).toBe(false);
    expect(hits("belgië", "BELGIË wint")).toBe(true);
    expect(hits("ï", "naïef")).toBe(false);
  });
  test("composed and decomposed é are the same word", () => {
    expect(hits("café", "Le cafe\u0301 ouvre")).toBe(true);
  });
  test("accents are not folded: economie does not match économie", () => {
    expect(hits("economie", "L'économie")).toBe(false);
  });
  test("a phrase matches across any whitespace, and regex characters are literal", () => {
    expect(hits("machine learning", "Machine\n  Learning at scale")).toBe(true);
    expect(hits("c++", "Learning C++ today")).toBe(true);
    expect(hits("a.b", "axb")).toBe(false);
  });
  test("title and teaser both count; the body text does not", () => {
    expect(matches(parseRules("want: zig", "r").rules[0]!, { ...item("t"), text: "zig zig" })).toBe(false);
  });
  test("mute source matches from the address start, not inside a path word", () => {
    const rule = parseRules("mute source: example.com/news", "r").rules[0]!;
    expect(matches(rule, item("t"))).toBe(true);
    expect(matches(rule, item("t", "", "https://other.com/a", "https://www.example.com/news/feed.xml"))).toBe(true);
    expect(matches(rule, item("t", "", "https://example.com/newsletter/a", "https://example.com/newsletter/feed"))).toBe(false);
    expect(matches(rule, item("t", "", "https://example.com/blog/a", "https://example.com/blog/feed"))).toBe(false);
  });
});

describe("parseSources", () => {
  test("urls, labels, comments, duplicates and allow host", () => {
    const s = parseSources("# feeds\nhttps://a.example/feed # A site\nhttp://192.168.1.5/rss\nhttps://a.example/feed\nallow host: 192.168.1.5\n", "sources.txt");
    expect(s).toEqual([
      { url: "https://a.example/feed", label: "A site", allowPrivate: false },
      { url: "http://192.168.1.5/rss", label: null, allowPrivate: true },
    ]);
  });
  test("a bad line names file, line and valid forms", () => {
    let e: UserError | null = null;
    try {
      parseSources("https://ok.example/f\nnot a url\n", "sources.txt");
    } catch (x) {
      e = x as UserError;
    }
    expect(e?.message).toContain("sources.txt line 2");
    expect(e?.hint).toContain("allow host: <host>");
    expect(() => parseSources("ftp://x.example/f", "s")).toThrow(UserError);
    expect(() => parseSources("allow host: a/b", "s")).toThrow(UserError);
  });
});

describe("workspace", () => {
  test("finds the folder from a subfolder and reads both files", () => {
    const dir = mkdtempSync(join(tmpdir(), "curio-ws-"));
    writeFileSync(join(dir, "sources.txt"), "https://a.example/feed\n");
    writeFileSync(join(dir, "rules.txt"), "want: rust\n");
    mkdirSync(join(dir, "site", "deep"), { recursive: true });
    expect(findWorkspace(join(dir, "site", "deep"))).toBe(dir);
    expect(readSources(dir)).toHaveLength(1);
    expect(readRules(dir).rules).toHaveLength(1);
  });
  test("no folder or missing file is a UserError", () => {
    const dir = mkdtempSync(join(tmpdir(), "curio-empty-"));
    expect(() => findWorkspace(dir)).toThrow(UserError);
    expect(() => readRules(dir)).toThrow(UserError);
  });
});
