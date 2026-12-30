import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import https from "node:https";
import { gzipSync } from "node:zlib";
import * as realDns from "node:dns/promises";
import { blockedHost, guardedFetch, isPrivateAddress, NetError } from "../src/net.ts";

const dnsTable: Record<string, string[]> = {};
mock.module("node:dns/promises", () => ({ ...realDns, lookup: async (h: string) => (dnsTable[h] ?? []).map((address) => ({ address, family: address.includes(":") ? 6 : 4 })) }));
afterAll(() => mock.module("node:dns/promises", () => realDns));

describe("address guard", () => {
  test.each([
    "127.0.0.1", "127.255.0.9", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "100.127.255.255", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:a00:1", "64:ff9b::7f00:1", "2002:7f00:1::", "64:ff9b:1::7f00:1", "::ffff:0:7f00:1", "2001:0:7f00:1::", "not an ip",
  ])("private: %s", (ip) => expect(isPrivateAddress(ip)).toBe(true));
  test.each(["8.8.8.8", "93.184.216.34", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "::ffff:8.8.8.8", "64:ff9b::808:808"])("public: %s", (ip) => expect(isPrivateAddress(ip)).toBe(false));
  test("names", () => {
    for (const h of ["localhost", "printer.local", "box.tail1234.ts.net", "x.localhost", "[::1]", "127.0.0.1", "[::ffff:7f00:1]"]) expect(blockedHost(new URL(`http://${h}/`).hostname)).not.toBeNull();
    expect(blockedHost("example.com")).toBeNull();
  });
  test("the number tricks resolve to the same literal before the guard sees them", async () => {
    for (const u of ["http://2130706433/", "http://0x7f.1/", "http://017700000001/", "http://127.1/"]) await expect(guardedFetch(u)).rejects.toThrow(/private/);
  });
  test("resolved addresses are checked, all of them", async () => {
    dnsTable["rebind.example"] = ["93.184.216.34", "10.0.0.5"];
    dnsTable["mapped.example"] = ["::ffff:192.168.0.1"];
    await expect(guardedFetch("https://rebind.example/")).rejects.toThrow(/resolves to 10\.0\.0\.5/);
    await expect(guardedFetch("https://mapped.example/")).rejects.toThrow(/private/);
  });
  test("unresolvable host is a network error", async () => {
    await expect(guardedFetch("https://nowhere.example/")).rejects.toMatchObject({ kind: "network" });
  });
  test("refuses other schemes, credentials, odd ports, bad urls", async () => {
    await expect(guardedFetch("file:///etc/passwd")).rejects.toThrow(/not http/);
    await expect(guardedFetch("http://user:pw@8.8.8.8/")).rejects.toThrow(/user name/);
    await expect(guardedFetch("http://8.8.8.8:6379/")).rejects.toThrow(/port 6379/);
    await expect(guardedFetch("nonsense")).rejects.toThrow(/not a URL/);
  });
});

describe("guardedFetch against a local server", () => {
  let hits: string[] = [];
  let live = 0;
  let peak = 0;
  const gz = gzipSync(Buffer.from("z".repeat(100_000)));
  const srv: ReturnType<typeof Bun.serve> = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req): Promise<Response> {
      const p = new URL(req.url).pathname;
      hits.push(`${p} ${req.headers.get("host")} ${req.headers.get("user-agent")}`);
      if (p === "/ok") return new Response("hello", { headers: { etag: '"v1"' } });
      if (p === "/big") return new Response("x".repeat(5000));
      if (p === "/bomb") return new Response(gz, { headers: { "content-encoding": "gzip" } });
      if (p === "/gz") return new Response(gzipSync(Buffer.from("zipped")), { headers: { "content-encoding": "gzip" } });
      if (p === "/hop1") return Response.redirect(`http://127.0.0.1:${srv.port}/ok`, 302);
      if (p === "/loop") return Response.redirect(`http://127.0.0.1:${srv.port}/loop`, 302);
      if (p === "/to-metadata") return Response.redirect("http://169.254.169.254/latest/meta-data", 302);
      if (p === "/slow") return new Promise<Response>((r) => setTimeout(() => r(new Response("late")), 1500));
      if (p === "/serial") {
        peak = Math.max(peak, ++live);
        await Bun.sleep(40);
        live--;
        return new Response("s");
      }
      if (new URL(req.url).pathname === "/echo") return new Response(`${req.method} ${await req.text()}`);
      return new Response("nope", { status: 404 });
    },
  });
  const url = (p: string) => `http://127.0.0.1:${srv.port}${p}`;
  afterAll(() => srv.stop(true));

  test("private address refused unless allowed, and nothing was sent", async () => {
    hits = [];
    await expect(guardedFetch(url("/ok"))).rejects.toMatchObject({ kind: "blocked" });
    expect(hits).toEqual([]);
    const r = await guardedFetch(url("/ok"), { allowPrivate: true });
    expect(r.status).toBe(200);
    expect(new TextDecoder().decode(r.body)).toBe("hello");
    expect(r.headers.get("etag")).toBe('"v1"');
    expect(hits[0]).toMatch(/Curio\//);
  });
  test("connects to the address that was checked, not to a second lookup", async () => {
    dnsTable["pinned.example"] = ["127.0.0.1"];
    hits = [];
    const r = await guardedFetch(`http://pinned.example:${srv.port}/ok`, { allowPrivate: true });
    expect(r.status).toBe(200);
    expect(hits[0]).toContain(`pinned.example:${srv.port}`);
  });
  test("redirect hops are followed, and checked again", async () => {
    expect((await guardedFetch(url("/hop1"), { allowPrivate: true })).url).toBe(url("/ok"));
    await expect(guardedFetch(url("/to-metadata"), { allowPrivate: true })).rejects.toMatchObject({ kind: "blocked" });
    await expect(guardedFetch(url("/loop"), { allowPrivate: true })).rejects.toMatchObject({ kind: "redirects" });
  });
  test("a redirect from https down to http is refused", async () => {
    const down = Object.assign(new EventEmitter(), { statusCode: 302, headers: { location: "http://8.8.8.8/feed" }, destroy() {} });
    const request = spyOn(https, "request").mockImplementation(((_: unknown, answer: (res: unknown) => void) => {
      queueMicrotask(() => (answer(down), down.emit("end")));
      return Object.assign(new EventEmitter(), { end() {}, destroy() {} });
    }) as never);
    try {
      await expect(guardedFetch("https://8.8.8.8/feed")).rejects.toThrow("redirect from https to http://8.8.8.8/feed refused");
    } finally {
      request.mockRestore();
    }
  });
  test("a post sends its body, and a redirect of it is not followed", async () => {
    const r = await guardedFetch(url("/echo"), { allowPrivate: true, post: "question" });
    expect(new TextDecoder().decode(r.body)).toBe("POST question");
    expect((await guardedFetch(url("/hop1"), { allowPrivate: true, post: "question" })).status).toBe(302);
  });
  test("size cap, on the wire and after decompression", async () => {
    await expect(guardedFetch(url("/big"), { allowPrivate: true, maxBytes: 1000 })).rejects.toMatchObject({ kind: "too big" });
    await expect(guardedFetch(url("/bomb"), { allowPrivate: true, maxBytes: 10_000 })).rejects.toMatchObject({ kind: "too big" });
    expect((await guardedFetch(url("/big"), { allowPrivate: true, maxBytes: 1000, truncate: true })).body.length).toBe(1000);
    expect(new TextDecoder().decode((await guardedFetch(url("/gz"), { allowPrivate: true })).body)).toBe("zipped");
  });
  test("timeout covers the whole call", async () => {
    await expect(guardedFetch(url("/slow"), { allowPrivate: true, timeoutMs: 200 })).rejects.toMatchObject({ kind: "timeout" });
  });
  test("one request per host at a time", async () => {
    const rs = await Promise.all([1, 2, 3, 4].map(() => guardedFetch(url("/serial"), { allowPrivate: true })));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(peak).toBe(1);
  });
  test("errors are NetError", async () => {
    await expect(guardedFetch(url("/ok"))).rejects.toBeInstanceOf(NetError);
  });
});

describe("304 with a content-encoding header", () => {
  test("is returned empty, not an 'unexpected end of file'", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response(null, { status: 304, headers: { "content-encoding": "gzip" } }) });
    try {
      const r = await guardedFetch(`http://127.0.0.1:${server.port}/`, { allowPrivate: true });
      expect(r.status).toBe(304);
      expect(r.body.length).toBe(0);
    } finally {
      server.stop(true);
    }
  });
});
