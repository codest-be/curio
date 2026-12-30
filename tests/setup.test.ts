import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settingsFile } from "../src/settings.ts";
import { askSetup, feedsInOpml } from "../src/setup.ts";
import { readRules, readSources } from "../src/workspace.ts";

const OPML = `<?xml version="1.0"?><opml version="2.0"><body>
<outline text="News"><outline type="rss" text="Harbour caf&#233;" xmlUrl="https://harbour.example/feed?a=1&#38;b=2"/><outline text="Old &gt; new" xmlUrl="https://tide.example/rss"/></outline>
<outline text="Bad" xmlUrl="javascript:alert(1)"/></body></opml>`;

/** Answers by a piece of the question; a list is used up one by one, then Enter. */
function person(answers: Record<string, string[]>, found: { url: string; title: string }[] = []) {
  const heard: string[] = [];
  const ask = (q: string) => answers[Object.keys(answers).find((k) => (k === ">" ? q === ">" : q.includes(k))) ?? ""]?.shift() ?? "";
  return { heard, talk: { ask, say: (t: string) => void heard.push(t), find: async () => found } };
}
const folder = () => join(mkdtempSync(join(tmpdir(), "curio-setup-")), "reading");

test("setup writes the chosen feed and the words, and asks again about words that are no rule", async () => {
  const dir = folder();
  const { talk, heard } = person(
    { "Sign in now": ["n"], ">": ["harbour.example"], "Which one": ["2"], "want more": ["c#", "rust, home assistant"], "never want": ["crypto"], "every morning": ["n"] },
    [{ url: "https://harbour.example/a", title: "A" }, { url: "https://harbour.example/b", title: "B\nmute: x" }],
  );
  expect(await askSetup(dir, talk)).toEqual({ workspace: dir, daily: false, alwaysOn: false });
  expect(readSources(dir).map((s) => s.url)).toEqual(["https://harbour.example/b"]);
  expect(readRules(dir).rules.map((r) => r.raw)).toEqual(["want: rust", "want: home assistant", "mute: crypto"]);
  expect(heard.join("\n")).toContain("Use plain words");
});

test("setup again keeps what is there and adds only new feeds", async () => {
  const dir = folder();
  const file = join(tmpdir(), `reader ${process.pid}.opml`);
  writeFileSync(file, OPML);
  await askSetup(dir, person({ "Sign in now": ["n"], ">": [`'${file}'`] }).talk);
  const before = readFileSync(join(dir, "sources.txt"), "utf8");
  const again = person({ "Sign in now": ["n"], ">": [file.replaceAll(" ", "\\ ")] });
  expect((await askSetup(dir, again.talk)).daily).toBe(true);
  expect(again.heard.join("\n")).toContain("with 2 sites");
  expect(readFileSync(join(dir, "sources.txt"), "utf8")).toBe(before);
});

test("setup does not move into a folder with other things in it", async () => {
  const taken = mkdtempSync(join(tmpdir(), "curio-taken-"));
  writeFileSync(join(taken, "CLAUDE.md"), "mine");
  const { talk } = person({ "Sign in now": ["n"], ">": ["harbour.example"], "want more": ["rust, rust"] }, [{ url: "https://harbour.example/a", title: "A" }]);
  expect((await askSetup(taken, talk)).workspace).toBe(join(taken, "curio"));
  expect(readdirSync(taken).sort()).toEqual(["CLAUDE.md", "curio"]);
  expect(readFileSync(join(taken, "CLAUDE.md"), "utf8")).toBe("mine");
  await askSetup(join(taken, "curio"), person({ "Sign in now": ["n"], "want more": ["rust, go"] }).talk);
  expect(readRules(join(taken, "curio")).rules.map((r) => r.raw)).toEqual(["want: rust", "want: go"]);
});

test("a transcription service lands in a settings file only its owner can read, and the key is left to the person", async () => {
  const before = { home: process.env.XDG_CONFIG_HOME, listen: process.env.CURIO_TRANSCRIBE };
  process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), "curio-config-"));
  delete process.env.CURIO_TRANSCRIBE;
  try {
    const { talk, heard } = person({ "Sign in now": ["n"], ">": ["harbour.example"], "Address of that service": ["https://s.example/v1"], "Which model": ["whisper-x"] }, [{ url: "https://harbour.example/a", title: "A" }]);
    await askSetup(folder(), talk);
    expect(readFileSync(settingsFile(), "utf8")).toBe("CURIO_TRANSCRIBE=https://s.example/v1\nCURIO_TRANSCRIBE_MODEL=whisper-x\nCURIO_TRANSCRIBE_KEY=\n");
    expect(statSync(settingsFile()).mode & 0o777).toBe(0o600);
    expect(heard.join("\n")).toContain("CURIO_TRANSCRIBE_KEY=");
  } finally {
    if (before.home === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = before.home;
    if (before.listen === undefined) delete process.env.CURIO_TRANSCRIBE;
    else process.env.CURIO_TRANSCRIBE = before.listen;
  }
});

test("an OPML file gives its web feeds and nothing else", () => {
  expect(feedsInOpml(OPML)).toEqual([{ url: "https://harbour.example/feed?a=1&b=2", title: "Harbour café" }, { url: "https://tide.example/rss", title: "Old > new" }]);
  expect(feedsInOpml("not a feed list")).toEqual([]);
});

test("an always-on machine on UTC asks for the zone, and only Linux is asked at all", async () => {
  const before = { home: process.env.XDG_CONFIG_HOME, zone: process.env.TZ };
  process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), "curio-config-"));
  process.env.TZ = "UTC";
  const answers = () => ({ "Sign in now": ["n"], ">": ["harbour.example"], "stay on": ["y"], "In which time zone": ["Brussels", "Europe/Brussels"] });
  const found = [{ url: "https://harbour.example/a", title: "A" }];
  try {
    expect((await askSetup(folder(), { ...person(answers(), found).talk, system: "darwin" })).alwaysOn).toBe(false);
    const { talk, heard } = person(answers(), found);
    expect((await askSetup(folder(), { ...talk, system: "linux" })).alwaysOn).toBe(true);
    expect(heard.join("\n")).toContain("No such time zone");
    expect(readFileSync(settingsFile(), "utf8")).toBe("TZ=Europe/Brussels\n");
    expect(process.env.TZ as string).toBe("Europe/Brussels");
  } finally {
    if (before.home === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = before.home;
    if (before.zone === undefined) delete process.env.TZ;
    else process.env.TZ = before.zone;
  }
});
