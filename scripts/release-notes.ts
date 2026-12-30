// Prints the release notes of a tag, and refuses a tag that is not ready: bun scripts/release-notes.ts v0.1.0
import { join } from "node:path";
import plugin from "../.claude-plugin/plugin.json";
import pkg from "../package.json";

export function releaseNotes(changelog: string, version: string): string {
  const section = changelog.split(/^## /m).slice(1).find((s) => s.split("\n", 1)[0]!.trim() === version);
  const notes = section?.slice(section.indexOf("\n") + 1).trim();
  if (!notes) throw new Error(`CHANGELOG.md has no notes under "## ${version}". Write what changed for the person who uses Curio, then tag again.`);
  return notes;
}

if (import.meta.main) {
  const tag = Bun.argv[2] ?? "";
  for (const [file, version] of [["package.json", pkg.version], [".claude-plugin/plugin.json", plugin.version]])
    if (tag !== `v${version}`) throw new Error(`The tag is "${tag}", but ${file} says ${version}. They have to match.`);
  console.log(releaseNotes(await Bun.file(join(import.meta.dir, "..", "CHANGELOG.md")).text(), pkg.version));
}
