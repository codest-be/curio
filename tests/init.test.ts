import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { run } from "../src/programs.ts";
import { initWorkspace } from "../src/init.ts";
import { readRules, readSources, findWorkspace } from "../src/workspace.ts";
import { UserError } from "../src/types.ts";

test("init makes a workspace that the parsers accept", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "curio-init-")), "reading");
  expect(initWorkspace(dir).sort()).toEqual(["CLAUDE.md", "rules.txt", "sources.txt"]);
  expect(readRules(dir).cap).toBe(10);
  expect(readSources(dir)).toEqual([]);
  expect(findWorkspace(dir)).toBe(dir);
  expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toContain("curio workflow");
});

test.skipIf(process.platform === "win32")("what a person reads is not for the others on the machine", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "curio-init-")), "reading");
  initWorkspace(dir);
  openDb(dir).close();
  for (const folder of [dir, join(dir, ".curio")]) expect(statSync(folder).mode & 0o077).toBe(0);
});

test("a helper program gets no keys", async () => {
  process.env.PROBE_API_KEY = "secret";
  try {
    const { out } = await run([process.execPath, "-e", "console.log(process.env.PROBE_API_KEY ?? 'none', !!process.env.PATH)"]);
    expect(out).toBe("none true");
  } finally {
    delete process.env.PROBE_API_KEY;
  }
});

test("init keeps a CLAUDE.md that is already there", () => {
  const dir = mkdtempSync(join(tmpdir(), "curio-init-"));
  writeFileSync(join(dir, "CLAUDE.md"), "mine");
  expect(initWorkspace(dir).sort()).toEqual(["rules.txt", "sources.txt"]);
  expect(readFileSync(join(dir, "CLAUDE.md"), "utf8")).toBe("mine");
});

test("init refuses a folder that is already a workspace and changes nothing", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "curio-init-")), "reading");
  initWorkspace(dir);
  const before = readFileSync(join(dir, "rules.txt"), "utf8");
  expect(() => initWorkspace(dir)).toThrow(UserError);
  expect(readFileSync(join(dir, "rules.txt"), "utf8")).toBe(before);
});
