import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
