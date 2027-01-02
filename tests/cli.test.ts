import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { parseArgs } from "../src/cli.ts";
import { clean } from "../src/workflow.ts";
import { localDate } from "../src/edition.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
function curio(args: string[], cwd: string) {
  const p = Bun.spawnSync(["bun", CLI, ...args], { cwd, env: { ...process.env, ANTHROPIC_API_KEY: "" } });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}
const temp = () => mkdtempSync(join(tmpdir(), "curio-cli-"));
function workspace(sources = "") {
  const root = temp();
  curio(["init", "reading"], root);
  const dir = join(root, "reading");
  if (sources) writeFileSync(join(dir, "sources.txt"), sources);
  return dir;
}

test("parseArgs reads flags and --dir in both forms", () => {
  const p = parseArgs(["up", "--fresh", "--json", "--dir=/x"]);
  expect([p.command, p.fresh, p.json, p.dir]).toEqual(["up", true, true, "/x"]);
  expect(parseArgs(["explain", "a", "b", "--dir", "/y"]).args).toEqual(["a", "b"]);
  expect(() => parseArgs(["up", "--dir"])).toThrow("--dir needs");
  expect(() => parseArgs(["up", "--fresh2"])).toThrow("Unknown option");
});

test("clean strips control characters and cuts to 80", () => {
  expect(clean("a\u001b[31mred\nline\u202e")).not.toMatch(/[\u0000-\u001f\u202e]/);
  expect(clean("x".repeat(200)).length).toBe(80);
});

test("version, help and exit codes", () => {
  const dir = temp();
  expect(curio(["version"], dir)).toMatchObject({ code: 0, out: expect.stringMatching(/^curio \d+\.\d+\.\d+\n$/) });
  const help = curio([], dir);
  expect(help.code).toBe(0);
  for (const c of ["init", "find", "up", "explain", "reference", "workflow", "doctor", "version", "--dir", "Exit codes"]) expect(help.out).toContain(c);
  expect(curio(["up", "--help"], dir).out).toContain("--fresh");
  const bad = curio(["frobnicate"], dir);
  expect(bad.code).toBe(2);
  expect(bad.err).toContain("Unknown command");
  expect(curio(["up", "--nope"], dir).code).toBe(2);
  expect(curio(["init"], dir).code).toBe(2);
});

test("init, then workflow says the next step", () => {
  const root = temp();
  expect(curio(["workflow"], root).out).toContain("curio init my-reading");
  expect(curio(["init", "reading"], root).code).toBe(0);
  expect(curio(["init", "reading"], root).code).toBe(1);
  const dir = join(root, "reading");
  expect(curio(["workflow"], dir).out).toContain("no feeds yet");
  expect(curio(["workflow", "--dir", root + "/reading"], root).out).toContain("no feeds yet");
});

test("workflow follows the state of the workspace", () => {
  const dir = workspace("https://a.example/feed.xml # A\n");
  expect(curio(["workflow"], dir).out).toContain("not built yet");

  const db = openDb(dir);
  db.run("insert into sources (url, name, last_error) values (?, ?, ?)", ["https://a.example/feed.xml", "A\u001b[2J", "HTTP 404"]);
  const failing = curio(["workflow"], dir).out;
  expect(failing).toContain("```");
  expect(failing).toContain("HTTP 404");
  expect(failing).not.toContain("\u001b");

  db.run("update sources set last_error = null");
  db.run("insert into editions (date, built_at, left_out) values (?, ?, 0)", [localDate(new Date()), new Date().toISOString()]);
  db.close();
  expect(curio(["workflow"], dir).out).toContain("not built yet");
  mkdirSync(join(dir, "site"));
  writeFileSync(join(dir, "site", "index.html"), "x");
  const ready = curio(["workflow"], dir).out;
  expect(ready).toContain("is built");
  expect(ready).toContain("curio explain");
  expect(ready).not.toContain("Summaries are missing");

  const again = openDb(dir);
  for (const [runs, next] of [[1, "run curio up."], [3, "run curio up --fresh."]] as const) {
    again.run("update editions set write_up_note = 'claude is not signed in', write_up_runs = ?", [runs]);
    expect(curio(["workflow"], dir).out).toContain(`Summaries are missing (claude is not signed in). Fix that, then ${next}`);
  }
  again.close();
});

test("a typo in rules.txt fails workflow and up with file and line, before any network", () => {
  const dir = workspace("https://127.0.0.1:9/feed.xml\n");
  writeFileSync(join(dir, "rules.txt"), "cap: 10\nwant rust\n");
  const flow = curio(["workflow"], dir);
  expect(flow.out).toContain("invalid");
  expect(flow.out).toContain("rules.txt");
  const up = curio(["up"], dir);
  expect(up.code).toBe(1);
  expect(up.err).toContain("rules.txt");
  expect(up.err).toContain("2");
});

test("a second up while one runs exits 3 and leaves the lock alone", async () => {
  const dir = workspace("https://127.0.0.1:9/feed.xml\n");
  mkdirSync(join(dir, ".curio"), { recursive: true });
  writeFileSync(join(dir, ".curio", "up.lock"), String(process.pid));
  const up = curio(["up"], dir);
  expect(up.code).toBe(3);
  expect(up.err).toContain("Another curio up is running");
  expect(await Bun.file(join(dir, ".curio", "up.lock")).text()).toBe(String(process.pid));
});

test("an empty lock file means busy, not stale", () => {
  const dir = workspace("https://127.0.0.1:9/feed.xml\n");
  mkdirSync(join(dir, ".curio"), { recursive: true });
  writeFileSync(join(dir, ".curio", "up.lock"), "");
  expect(curio(["up"], dir).code).toBe(3);
});

test("up with no feeds says what to do", () => {
  const up = curio(["up"], workspace());
  expect(up.code).toBe(1);
  expect(up.err).toContain("curio find");
});

test("doctor runs in a workspace and in none", () => {
  const dir = workspace();
  const out = curio(["doctor", "--json"], dir);
  expect(out.code).toBe(0);
  const checks = JSON.parse(out.out) as { name: string; status: string }[];
  expect(checks.find((c) => c.name === "rules.txt")?.status).toBe("ok");
  expect(checks.find((c) => c.name === "ANTHROPIC_API_KEY")?.status).toBe("ok");
  expect(curio(["doctor"], temp()).code).toBe(0);
});

test("an address with a token in it is shown without the token", async () => {
  const { bare } = await import("../src/workflow.ts");
  expect(bare("http://user:pw@host.test:8080/private.xml?token=SECRET#x")).toBe("http://host.test:8080/private.xml?…");
  expect(bare("https://example.com/feed.xml")).toBe("https://example.com/feed.xml");
});

test("a folder that does not exist is said so", async () => {
  const { findWorkspace } = await import("../src/workspace.ts");
  expect(() => findWorkspace("/nonexistent/curio-folder")).toThrow("does not exist");
});

test("a stray argument is wrong usage, not ignored", async () => {
  const { main } = await import("../src/cli.ts");
  const was = console.error;
  console.error = () => {};
  try {
    expect(await main(["up", "stray"])).toBe(2);
  } finally {
    console.error = was;
  }
});

test("doctor and workflow, like up, know when the database is gone or empty and a backup exists", async () => {
  const { backUp, lostDatabase, openDb } = await import("../src/db.ts");
  const { rmSync, writeFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "curio-lost-"));
  const db = openDb(dir);
  expect(lostDatabase(dir)).toBeNull();
  backUp(db, dir, new Date());
  db.close();
  const file = join(dir, ".curio", "db.sqlite");
  writeFileSync(file, "");
  expect(lostDatabase(dir)?.file).toBe(file);
  rmSync(file);
  expect(lostDatabase(dir)?.saved).toContain("backup");
  const { workflow } = await import("../src/workflow.ts");
  writeFileSync(join(dir, "sources.txt"), "https://example.com/feed.xml\n");
  writeFileSync(join(dir, "rules.txt"), "cap: 10\n");
  expect((await workflow(dir, new Date())).text).toContain("backup");
  rmSync(dir, { recursive: true });
});

test("save takes one address, and fetches no private one", () => {
  const dir = workspace();
  expect(curio(["save"], dir).code).toBe(2);
  expect(curio(["save", "http://127.0.0.1/post"], dir)).toMatchObject({ code: 1, err: expect.stringContaining("private or local address") });
  expect(curio(["save", "https://youtu.be/abc"], dir).err).toContain("not videos or podcasts");
  expect(curio(["save", "--help"], dir).out).toContain("Saved > To read");
});
