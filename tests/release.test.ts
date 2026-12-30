import { expect, test } from "bun:test";
import { join } from "node:path";
import plugin from "../.claude-plugin/plugin.json";
import pkg from "../package.json";
import { releaseNotes } from "../scripts/release-notes.ts";

test("the current version has release notes, and the plugin has the same version", async () => {
  expect(plugin.version).toBe(pkg.version);
  expect(releaseNotes(await Bun.file(join(import.meta.dir, "../CHANGELOG.md")).text(), pkg.version).length).toBeGreaterThan(40);
});

test("release notes are one version's section, and an empty or missing one is refused", () => {
  const log = "# Changelog\n\nIntro.\n\n## 1.1.0\n\n- New.\n\n### Fixed\n\n- A bug.\n\n## 1.1\n\n## 1.0.0\n\n- First.\n";
  expect(releaseNotes(log, "1.1.0")).toBe("- New.\n\n### Fixed\n\n- A bug.");
  expect(releaseNotes(log, "1.0.0")).toBe("- First.");
  expect(() => releaseNotes(log, "1.1")).toThrow('no notes under "## 1.1"');
  expect(() => releaseNotes(log, "2.0.0")).toThrow("CHANGELOG.md");
});
