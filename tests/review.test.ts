import { afterAll, describe, expect, mock, test } from "bun:test";
import * as realDns from "node:dns/promises";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { openDb } from "../src/db.ts";
import { htmlToText, parseFeed } from "../src/feed.ts";
import { guardedFetch } from "../src/net.ts";
import { candidates } from "../src/rank.ts";
import { sourcePlate } from "../src/render/mark.ts";

const dnsTable: Record<string, string> = {};
mock.module("node:dns/promises", () => ({ ...realDns, lookup: async (h: string) => (dnsTable[h] ? [{ address: dnsTable[h], family: 4 }] : realDns.lookup(h, { all: true })) }));
afterAll(() => mock.module("node:dns/promises", () => realDns));

const timed = (f: () => unknown) => {
  const t = Date.now();
  f();
  return Date.now() - t;
};

describe("hostile feed text", () => {
  test("a huge feed title is clipped, and drawing its mark stays fast", () => {
    const { name } = parseFeed(`<rss><channel><title>${"word ".repeat(4000)}</title></channel></rss>`, "https://a.example/feed");
    expect(name.length).toBeLessThanOrEqual(81);
    expect(timed(() => sourcePlate("word ".repeat(4000)))).toBeLessThan(200);
  });
  test("unclosed script and style openers are linear, closed blocks are removed", () => {
    expect(timed(() => expect(htmlToText("<script ".repeat(25000)).trim()).toBe(""))).toBeLessThan(200);
    expect(timed(() => htmlToText("<style>".repeat(28000)))).toBeLessThan(200);
    expect(htmlToText("a<script>x<1</script>b<STYLE>p{}</style >c")).toBe("a b c");
  });
  test("bidi controls are stripped", () => {
    expect(htmlToText("Evil\u202e Source\u2066")).toBe("Evil Source");
  });
});

describe("net", () => {
  const stall = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: (req) =>
      new URL(req.url).pathname === "/redirect"
        ? Response.redirect(`http://127.0.0.1:${other.port}/`, 302)
        : new Response(new ReadableStream({ start: (c) => void c.enqueue(new TextEncoder().encode("partial")) })),
  });
  const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("secret") });
  afterAll(() => (stall.stop(true), other.stop(true)));

  test("a timeout in the middle of a body is an error, not a short success", async () => {
    await expect(guardedFetch(`http://127.0.0.1:${stall.port}/`, { allowPrivate: true, timeoutMs: 300 })).rejects.toMatchObject({ kind: "timeout" });
  });
  test("allow host: covers that host and port, not another port on it", async () => {
    await expect(guardedFetch(`http://127.0.0.1:${stall.port}/redirect`, { allowPrivate: true })).rejects.toMatchObject({ kind: "blocked" });
  });
  test("https reaches the address that was checked under its own name, and refuses a certificate nobody vouches for", async () => {
    const dir = mkdtempSync(join(tmpdir(), "curio-tls-"));
    const made = Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=pinned.example", "-addext", "subjectAltName=DNS:pinned.example", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")]);
    expect(made.exitCode).toBe(0);
    const secure = Bun.serve({ port: 0, hostname: "127.0.0.1", tls: { key: Bun.file(join(dir, "key.pem")), cert: Bun.file(join(dir, "cert.pem")) }, fetch: () => new Response("secret") });
    dnsTable["pinned.example"] = "127.0.0.1";
    try {
      await expect(guardedFetch(`https://pinned.example:${secure.port}/`, { allowPrivate: true })).rejects.toThrow(/self.signed/i);
    } finally {
      delete dnsTable["pinned.example"];
      secure.stop(true);
    }
  });
});

describe("sources", () => {
  test("items of a source no longer in sources.txt are not candidates", () => {
    const d = openDb(mkdtempSync(join(tmpdir(), "curio-rv-")));
    const now = new Date("2026-12-30T05:30:00Z");
    const t = new Date(now.getTime() - 3600e3).toISOString();
    for (const [id, src] of [["a", "https://kept.example/feed"], ["b", "https://removed.example/feed"]] as const)
      d.run("insert into items (id, url, source_url, source_name, title, teaser, text, kind, minutes, published_at, first_seen_at) values (?,?,?,?,?,?,?,?,?,?,?)", [id, `https://x.example/${id}`, src, src, id, "", "", "article", null, t, t]);
    expect(candidates(d, now).map((i) => i.id).sort()).toEqual(["a", "b"]);
    expect(candidates(d, now, new Set(["https://kept.example/feed"])).map((i) => i.id)).toEqual(["a"]);
  });
  test("when every source is resting, up says so and leaves today open", async () => {
    const srv = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("slow", { status: 429, headers: { "retry-after": "60" } }) });
    const ws = mkdtempSync(join(tmpdir(), "curio-ws-"));
    mkdirSync(join(ws, ".curio"));
    writeFileSync(join(ws, "sources.txt"), `http://127.0.0.1:${srv.port}/feed\nallow host: 127.0.0.1:${srv.port}\n`);
    writeFileSync(join(ws, "rules.txt"), "cap: 5\n");
    const err = mock((..._a: unknown[]) => {});
    const real = console.error;
    console.error = err as never;
    try {
      expect(await main(["up", "--dir", ws])).toBe(1);
    } finally {
      console.error = real;
      srv.stop(true);
    }
    expect(String(err.mock.calls[0]![0])).toContain("No source answered");
  });
});
