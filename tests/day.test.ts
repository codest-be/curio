import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { openDb } from "../src/db.ts";
import { doctor } from "../src/doctor.ts";
import { claudeProgram } from "../src/programs.ts";
import { asUserError } from "../src/trouble.ts";

const root = mkdtempSync(join(tmpdir(), "curio-day-"));
const ws = join(root, "reading");
const before = { path: process.env.PATH, listen: process.env.CURIO_TRANSCRIBE };
const titles = ["First tide", "Second tide", "Harbour lights"];
const server: ReturnType<typeof Bun.serve> = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => new Response(`<rss version="2.0"><channel><title>Harbour</title>${titles.map((t, i) => `<item><title>${t}</title><link>https://harbour.example/${i}</link><pubDate>${new Date(Date.now() - i * 36e5).toUTCString()}</pubDate><description>${`${t} brings the boats in. `.repeat(60)}</description></item>`).join("")}</channel></rss>`),
});
const printed: string[] = [];
const spies = [spyOn(console, "log"), spyOn(console, "error")].map((s) => s.mockImplementation((...a: unknown[]) => void printed.push(a.join(" "))));
const curio = async (...args: string[]) => {
  printed.length = 0;
  return { code: await main([...args, "--dir", ws]), text: printed.join("\n") };
};
const page = () => readFileSync(join(ws, "site", "index.html"), "utf8");
const sources = (port = server.port) => writeFileSync(join(ws, "sources.txt"), `allow host: 127.0.0.1\nhttp://127.0.0.1:${port}/feed\n`);

beforeAll(async () => {
  const claude = join(root, "claude");
  writeFileSync(claude, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "..", "scripts", "fake-claude.ts")}" "$@"\n`);
  chmodSync(claude, 0o755);
  process.env.PATH = `${root}:${before.path}`;
  delete process.env.CURIO_TRANSCRIBE;
  if (claudeProgram() !== claude) throw new Error(`this test would call the real ${claudeProgram()}`);
  await main(["init", ws]);
  sources();
});
afterAll(() => {
  process.env.PATH = before.path;
  if (before.listen !== undefined) process.env.CURIO_TRANSCRIBE = before.listen;
  for (const s of spies) s.mockRestore();
  void server.stop(true);
  rmSync(root, { recursive: true, force: true });
});

test("looking does not make a database", async () => {
  await doctor(ws, new Date());
  expect(existsSync(join(ws, ".curio"))).toBe(false);
});

test("a morning: fetched, picked, written up, built and backed up", async () => {
  const { code, text } = await curio("up");
  expect([code, text]).toEqual([0, expect.stringContaining("3 picks, 0 left out. Write-ups: ok")]);
  expect(page()).toContain("The stand-in opens the day");
  expect(page()).toContain("Told by the stand-in");
  expect(page()).toContain("The newest of 3 new items");
  expect(readdirSync(join(ws, ".curio", "backup"))).toEqual([expect.stringMatching(/^[a-z]+day\.sqlite$/)]);
});

test("the second run of a day picks nothing new", async () => {
  titles.unshift("A late boat");
  expect((await curio("up")).text).toContain("Today was already picked");
  expect(page()).not.toContain("A late boat");
});

test("a device that cannot be told does not spoil the run", async () => {
  const db = openDb(ws);
  db.run("insert into devices (endpoint, p256dh, auth) values ('https://127.0.0.1/secret', ?, ?)", ["BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", "BTBZMqHH6r4Tts7J_aSIgg"]);
  const { code, text } = await curio("up");
  expect([code, text]).toEqual([0, expect.stringContaining("a device did not get its notification: 127.0.0.1: 127.0.0.1 is a private or local address")]);
  expect(text).not.toContain("secret");
  expect((await doctor(ws, new Date())).find((c) => c.name === "notifications")?.detail).toBe("to 1 device");
  db.run("delete from devices");
  db.close();
});

test("a run that fails says why on the page and in doctor, and the next good one takes it away", async () => {
  sources(9);
  expect((await curio("up", "--fresh")).code).toBe(1);
  expect(page()).toContain("The last run failed");
  expect(page()).toContain("No source answered, so nothing was picked");
  expect(page()).toContain("First tide");
  const told = async () => (await doctor(ws, new Date())).find((c) => c.name === "last run");
  expect(await told()).toMatchObject({ status: "warn", detail: expect.stringContaining("No source answered") });
  sources();
  expect((await curio("up")).code).toBe(0);
  expect(page()).not.toContain("The last run failed");
  expect(await told()).toMatchObject({ status: "ok" });
});

test("keep writes a pick to kept.txt once, by its place or its title", async () => {
  const kept = () => readFileSync(join(ws, "kept.txt"), "utf8").split("\n").filter((l) => l.startsWith("https"));
  expect((await curio("keep", "2")).code).toBe(0);
  expect(kept()).toEqual([expect.stringMatching(/^https:\/\/harbour\.example\/1 # Second tide \(Harbour, \d{4}-\d\d-\d\d\)$/)]);
  expect((await curio("keep", "second")).text).toContain("Already in kept.txt");
  expect((await curio("keep", "tide")).text).toContain("2 picks match");
  expect((await curio("keep", "nothing like it")).code).toBe(1);
  expect(kept()).toHaveLength(1);
});

test("an empty lock holds for a moment, then counts as left behind", async () => {
  const lock = join(ws, ".curio", "up.lock");
  writeFileSync(lock, "");
  expect((await curio("up")).code).toBe(3);
  const past = Date.now() / 1000 - 60;
  utimesSync(lock, past, past);
  expect((await curio("up")).code).toBe(0);
});

test("a damaged or missing database says how to put the backup back, and doing so works", async () => {
  const file = join(ws, ".curio", "db.sqlite");
  for (const extra of ["-wal", "-shm"]) rmSync(file + extra, { force: true });
  writeFileSync(file, "this is not a database, ".repeat(100));
  const damaged = await curio("up");
  expect([damaged.code, damaged.text]).toEqual([1, expect.stringContaining(".curio/backup")]);
  rmSync(file);
  expect((await curio("up")).text).toContain("Put the last backup back");
  const [backup] = readdirSync(join(ws, ".curio", "backup"));
  renameSync(join(ws, ".curio", "backup", backup!), file);
  expect((await curio("up")).code).toBe(0);
  expect(page()).toContain("First tide");
});

test("a full or read-only disk is said in plain words", () => {
  const error = (code: string) => asUserError(Object.assign(new Error("x"), { code }));
  expect(error("ENOSPC").message).toBe("The disk is full");
  expect(error("SQLITE_FULL").message).toBe("The disk is full");
  expect(error("EROFS").hint).toContain("read-only");
  expect(asUserError(new Error("odd")).message).toBe("unexpected error: odd");
});
