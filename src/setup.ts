import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { XMLParser } from "fast-xml-parser";
import { findFeeds } from "./discover.ts";
import { initWorkspace } from "./init.ts";
import { claudeProgram } from "./programs.ts";
import { parseRules } from "./rules.ts";
import { isZone } from "./schedule.ts";
import { addSettings } from "./settings.ts";
import { UserError } from "./types.ts";
import { clean } from "./workflow.ts";
import { readRules, readSources } from "./workspace.ts";
import { claudeReady } from "./writeup.ts";

export type Talk = {
  ask: (question: string) => string;
  say: (text: string) => void;
  find?: typeof findFeeds;
  system?: NodeJS.Platform;
};

type Feed = { url: string; title: string };

/** The feeds in the file that other readers export (OPML). */
export function feedsInOpml(text: string): Feed[] {
  const found: Feed[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    const { "@xmlUrl": url, "@title": title, "@text": label } = node as Record<string, unknown>;
    if (typeof url === "string" && /^https?:\/\/\S+$/i.test(url.trim())) found.push({ url: url.trim(), title: String(title ?? label ?? "") });
    Object.values(node).forEach(walk);
  };
  walk(new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@", parseAttributeValue: false, htmlEntities: true }).parse(text));
  return found;
}

const asPath = (answer: string) => {
  const bare = answer.replace(/^(['"])(.*)\1$/, "$2");
  const plain = process.platform === "win32" ? bare : bare.replace(/\\(.)/g, "$1"); // a file dropped on the terminal
  return resolve(plain.replace(/^~(?=[/\\]|$)/, homedir()));
};

function addLines(file: string, lines: string[]) {
  const before = readFileSync(file, "utf8");
  writeFileSync(file, `${before.trimEnd()}\n${lines.join("\n")}\n`);
}

/** Returns the lines it added to sources.txt. */
export function addFeeds(workspace: string, feeds: Feed[]): string[] {
  const have = new Set(readSources(workspace).map((s) => s.url));
  const fresh = feeds.filter((f) => !have.has(f.url) && have.add(f.url));
  const added = fresh.map((f) => (f.title ? `${f.url} # ${clean(f.title)}` : f.url));
  if (added.length) addLines(join(workspace, "sources.txt"), added);
  return added;
}

async function checkClaude({ ask, say }: Talk) {
  let state = await claudeReady();
  if (!state.ok && claudeProgram() !== "claude") {
    if (/^(y|yes|)$/i.test(ask("Claude is not signed in. Sign in now? It opens your browser. [Y/n]"))) {
      await Bun.spawn([claudeProgram(), "auth", "login"], { env: process.env, stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;
      state = await claudeReady();
    }
  }
  if (state.ok) return say(`✓ Claude is ready (${state.detail})`);
  say("! No summaries yet: Curio uses Claude Code for those. The page works without them.");
  if (claudeProgram() === "claude") say(process.platform === "win32" ? "  Get it with:  irm https://claude.ai/install.ps1 | iex" : "  Get it with:  curl -fsSL https://claude.ai/install.sh | bash");
}

async function askSites(workspace: string, { ask, say, find = findFeeds }: Talk) {
  say("\nWhich sites, blogs, podcasts or YouTube channels do you like?\nType an address, or the path of an OPML file from another reader. Press Enter when you are done.");
  for (;;) {
    const answer = ask(">");
    if (!answer) {
      if (readSources(workspace).length) return;
      if (/^(y|yes)$/i.test(ask("Curio needs at least one site. Stop here? [y/N]"))) throw new UserError("No sites yet", "Run curio setup again when you have one.");
      continue;
    }
    if (/\.(opml|xml)['"]?$/i.test(answer) && !/^https?:/i.test(answer)) {
      const file = asPath(answer);
      if (!existsSync(file)) say(`  There is no file ${file}`);
      else {
        const feeds = feedsInOpml(readFileSync(file, "utf8"));
        say(feeds.length ? `  ✓ ${addFeeds(workspace, feeds).length} new feeds from ${feeds.length} in the file` : "  No feeds in that file. Export as OPML in your other reader.");
      }
      continue;
    }
    let feeds: Feed[];
    try {
      feeds = await find(answer);
    } catch (e) {
      say(`  ${e instanceof UserError ? `${e.message}. ${e.hint ?? ""}` : "That address did not work."}`);
      continue;
    }
    if (!feeds.length) {
      say("  No feed found there. Try the address of one post, or of the feed itself.");
      continue;
    }
    let chosen = feeds[0]!;
    if (feeds.length > 1) {
      feeds.forEach((f, i) => say(`  ${i + 1}. ${clean(f.title)}  ${clean(f.url, 100)}`));
      chosen = feeds[Number(ask(`  Which one? [1-${feeds.length}, Enter for 1]`)) - 1] ?? chosen;
    }
    say(addFeeds(workspace, [chosen]).length ? `  ✓ ${clean(chosen.title)}` : "  You already have that one.");
  }
}

function askWords(workspace: string, kind: "want" | "mute", question: string, { ask, say }: Talk) {
  for (;;) {
    const lines = [...new Set(ask(question).split(",").map((w) => w.trim()).filter(Boolean).map((w) => `${kind}: ${w}`))];
    if (!lines.length) return;
    try {
      parseRules(lines.join("\n"), "your answer");
      const have = new Set(readRules(workspace).rules.map((r) => r.raw));
      const fresh = lines.filter((l) => !have.has(l));
      if (fresh.length) addLines(join(workspace, "rules.txt"), fresh);
      return;
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      say("  Use plain words with commas between them, such as: rust, home assistant");
    }
  }
}

function askListening({ ask, say }: Talk) {
  if (process.env.CURIO_TRANSCRIBE) return;
  say("\nCurio summarises a podcast when its feed has a transcript. For the others, a transcription service can listen: OpenAI, Groq, or your own server.");
  const address = ask("Address of that service, such as https://api.groq.com/openai/v1, or Enter to skip.\n>");
  if (!address) return;
  if (!URL.canParse(address) || !/^https?:/i.test(address)) return say("  That is no web address, so this is skipped. Run curio setup again to try once more.");
  const model = ask("Which model? For Groq: whisper-large-v3-turbo\n>");
  const file = addSettings({ CURIO_TRANSCRIBE: address, CURIO_TRANSCRIBE_MODEL: model, CURIO_TRANSCRIBE_KEY: "" });
  process.env.CURIO_TRANSCRIBE = address;
  say(`  ✓ Saved. If the service needs a key, type it yourself after CURIO_TRANSCRIBE_KEY= in\n    ${file}\n    Only you can read that file, and Curio never shows the key.`);
}

function askAlwaysOn({ ask, say }: Talk): boolean {
  if (!/^(y|yes)$/i.test(ask("\nDoes this machine stay on, like a home server? Then Curio can run without you logged in, and show the page on your phone. [y/N]"))) return false;
  if (/^(Etc\/)?(UTC|UCT|GMT|Universal|Zulu)$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone)) {
    for (;;) {
      const zone = ask("This machine's clock runs on UTC. In which time zone is your morning? Such as Europe/Brussels, or Enter to keep UTC.\n>");
      if (!zone) break;
      if (isZone(zone)) {
        addSettings({ TZ: zone });
        process.env.TZ = zone;
        break;
      }
      say("  No such time zone. Write it as Continent/City, such as Europe/Brussels or America/New_York.");
    }
  }
  return true;
}

/** Asks what it needs and writes the workspace. Returns the folder, whether to run every day, and whether the machine is always on. */
export async function askSetup(dir: string | undefined, talk: Talk): Promise<{ workspace: string; daily: boolean; alwaysOn: boolean }> {
  const { ask, say } = talk;
  say("Curio makes one page a day from the sites you like.\n");
  await checkClaude(talk);

  const fallback = dir ?? join(homedir(), "curio");
  let workspace = dir ? resolve(dir) : asPath(ask(`\nWhere should Curio keep your pages? [${fallback}]`) || fallback);
  const isKnown = () => existsSync(join(workspace, "sources.txt")) && existsSync(join(workspace, "rules.txt"));
  const isTaken = () => !isKnown() && existsSync(workspace) && (!statSync(workspace).isDirectory() || readdirSync(workspace).length > 0);
  while (isTaken()) {
    const other = ask(`${workspace} has other things in it, and Curio wants a folder of its own. Which folder? [${join(workspace, "curio")}]`);
    workspace = other ? asPath(other) : join(workspace, "curio");
  }
  const known = isKnown();
  if (!known) initWorkspace(workspace);
  const have = readSources(workspace).length;
  say(known ? `✓ Found ${workspace}, with ${have} ${have === 1 ? "site" : "sites"}` : `✓ Made ${workspace}`);

  await askSites(workspace, talk);
  askWords(workspace, "want", "\nAnything you want more of? Words with commas between them, or Enter to skip.\n>", talk);
  askWords(workspace, "mute", "\nAnything you never want to see?\n>", talk);
  askListening(talk);
  const daily = /^(y|yes|)$/i.test(ask("\nMake a new page every morning? [Y/n]"));
  return { workspace, daily, alwaysOn: daily && talk.system === "linux" && askAlwaysOn(talk) };
}
