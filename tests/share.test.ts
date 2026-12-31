import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freeTailnetPort, isPublic, servePages, tailnetPortOf, webUnit, type ServeStatus } from "../src/share.ts";

const dir = mkdtempSync(join(tmpdir(), "curio-share-"));
for (const [folder, words] of [[".site-a", "one"], [".site-b", "two"]] as const) {
  mkdirSync(join(dir, folder, "archive"), { recursive: true });
  writeFileSync(join(dir, folder, "index.html"), words);
  writeFileSync(join(dir, folder, "archive", "index.html"), "older");
}
writeFileSync(join(dir, "rules.txt"), "secret");
symlinkSync(join(dir, ".site-a"), join(dir, "site"));
const server = servePages(dir, 0);
afterAll(() => void server.stop(true));
const get = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);

/** fetch tidies ../ away, so this sends the path as it is. */
const raw = (path: string) =>
  new Promise<string>((done) => {
    let answer = "";
    const socket = connect(server.port!, "127.0.0.1", () => socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
    socket.on("data", (d) => (answer += d)).on("close", () => done(answer));
  });

test("refuses a name that is not this machine, an address or a tailnet name, so a rebound domain cannot read the list", async () => {
  const asked = (host: string) => get("/api/saved", { headers: { host } }).then((r) => r.status);
  expect(await asked("rebind.evil.example:4107")).toBe(421);
  expect(await asked("evil.example")).toBe(421);
  for (const ok of ["127.0.0.1:8097", "localhost:8097", "[::1]:8097", "homeserver", "homeserver.tail1234.ts.net"]) expect(await asked(ok)).toBe(200);
});

test("serves the page, a folder's page, and the new page once the link moves", async () => {
  expect(await (await get("/")).text()).toBe("one");
  expect((await get("/")).headers.get("content-type")).toContain("text/html");
  expect(await (await get("/archive")).text()).toBe("older");
  expect((await get("/nope.html")).status).toBe(404);
  expect((await get("/", { method: "POST" })).status).toBe(405);
  rmSync(join(dir, "site"));
  symlinkSync(join(dir, ".site-b"), join(dir, "site"));
  expect(await (await get("/")).text()).toBe("two");
});

test("the page is served to this machine only", () => {
  expect(server.hostname).toBe("127.0.0.1");
});

test("nothing outside the site folder can be read", async () => {
  for (const path of ["/../rules.txt", "/..%2frules.txt", "/%2e%2e/rules.txt", "/archive/..%2f..%2frules.txt", "/..%2f.site-a/index.html", "/%00", "/%zz", "//etc/passwd"]) {
    const answer = await raw(path);
    expect(answer).toMatch(/^HTTP\/1.1 404/);
    expect(answer).not.toContain("secret");
  }
});

test("the port on the tailnet is one nobody uses, and never one open to the internet", () => {
  const status: ServeStatus = {
    TCP: { "443": { HTTPS: true }, "8444": { HTTPS: true } },
    Web: { "box.tail.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:80" } } }, "box.tail.ts.net:8444": { Handlers: { "/": { Proxy: "http://127.0.0.1:8090" } } } },
    AllowFunnel: { "box.tail.ts.net:8443": true },
  };
  expect(freeTailnetPort(status)).toBe(8445);
  expect(freeTailnetPort({})).toBe(8443);
  expect(tailnetPortOf(status, 8090)).toBe(8444);
  expect(tailnetPortOf(status, 8091)).toBeNull();
  expect([8443, 8444].map((p) => isPublic(status, p))).toEqual([true, false]);
});

test("the unit keeps an odd folder name as one argument", () => {
  expect(webUnit("/opt/my tools/curio", `/home/ann/50% "x"`, 8090)).toContain(`ExecStart="/opt/my tools/curio" serve 8090 --dir "/home/ann/50%% \\"x\\""\n`);
});
