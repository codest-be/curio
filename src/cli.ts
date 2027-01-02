import { closeSync, existsSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import pkg from "../package.json";
import { asUserError } from "./trouble.ts";
import { UserError, type FetchReport, type Verdict } from "./types.ts";
import { bare, clean, workflow } from "./workflow.ts";

class Busy extends UserError {}
class Usage extends UserError {}

export const EXIT = { ok: 0, problem: 1, usage: 2, busy: 3 } as const;

const HELP = `curio ${pkg.version}: your feeds as one page a day.

Usage: curio <command> [options]

  setup [dir]       ask what you like, make the first page and open it
  init <dir>        make a workspace: sources.txt, rules.txt, CLAUDE.md
  find <url>        find a site's feeds; prints lines to paste into sources.txt
  save <url>        put one blog article under Saved, and follow its blog
  up                fetch, pick, write up and build today's page (safe to repeat)
  open              open today's page in your browser
  schedule on|off   make the page every morning, or stop doing that
  share on|off      show the page to your own devices on Tailscale (Linux), or stop
  serve <port>      show the page on this machine only; share uses this
  keep <query>      note a pick in kept.txt, a text list: its place on today's page (1 is the lead) or a title
  explain <query>   why an item was picked or left out (id prefix, title, source or URL)
  reference         print every valid line for rules.txt
  workflow          what to do next in this workspace, as exact commands
  doctor            check the workspace, claude and the schedule
  version           print the version

Options:
  --dir <folder>    the workspace (default: the current folder or the nearest one above)
  --json            machine-readable output (find, up, explain, doctor)
  --fresh           up only: throw away today's picks and choose again
  -h, --help        this text; "curio <command> --help" for one command

Exit codes: 0 done, 1 a problem you can fix (the message says how), 2 wrong usage,
3 another "curio up" is running. Only "up" calls a model.
Start here: curio setup (an agent uses init, find, up and schedule on instead)`;

const COMMAND_HELP: Record<string, string> = {
  setup: "curio setup [dir]\n  Asks for your sites and the words you want or never want, makes the first page and opens it.\n  Safe to run again: it adds to what you have. Needs a person at a terminal.",
  open: "curio open [--dir <folder>]\n  Opens today's page in your browser: the shared one if `curio share` is on here, else the file.",
  schedule: "curio schedule on|off [--dir <folder>]\n  on: runs `curio up` at 06:30 and 12:30, or when the machine is back. Uses launchd on a Mac, systemd on Linux and Task Scheduler on Windows.\n  off: stops that. Your pages and files stay.",
  share: "curio share on|off [--dir <folder>]\n  on: serves the page on this machine and lets Tailscale show it to your own devices, never to the internet. Asks for your password (sudo). Linux with systemd.\n  off: stops both. Your pages and files stay.",
  serve: "curio serve <port> [--dir <folder>]\n  Serves site/ and the saved list at http://127.0.0.1:<port>/ until you stop it. Other machines cannot reach it.",
  init: "curio init <dir>\n  Makes <dir> with sources.txt, rules.txt and CLAUDE.md. Refuses to touch a folder that is already a workspace.",
  find: "curio find <url> [--json]\n  Looks for the feeds of a site. Prints one line per feed: `<feed url> # <title>`. Paste the ones you want into sources.txt.\n  Exit 1 when none is found.",
  save: "curio save <url> [--dir <folder>]\n  Takes the address of one blog article. It goes to Saved > To read and is not picked for your page.\n  Finds the blog's feed and adds it to sources.txt without asking; new posts compete for a place as usual.\n  This is the Saved list of the page. `curio keep` is something else: it notes a pick in kept.txt.",
  up: "curio up [--fresh] [--dir <folder>] [--json]\n  Fetches your sources, picks today's items by the rules in rules.txt, asks Claude for the short write-ups, builds site/.\n  Running it again the same day only retries missing write-ups and rebuilds the page; --fresh re-picks.\n  Reads rules.txt first, so a typo fails before any network call. Exit 3 if another run is in progress.",
  keep: "curio keep <query>\n  Query is a place on today's page (1 is the lead, 2 the first row), or part of a title from any edition.\n  Adds its address and title to kept.txt. Nothing else changes: it does not steer your picks.\n  kept.txt is not the Saved list on your page. To put an article there: curio save <url>.",
  explain: "curio explain <query> [--json]\n  Query is an id prefix, part of a title, a source name or a URL. With several matches it lists them; narrow the query.\n  Says which rules.txt line decided the item, and suggests a line to change it.",
  reference: "curio reference\n  Prints the rules grammar, straight from the parser.",
  workflow: "curio workflow\n  Reads the workspace and prints the next commands: no workspace, no sources, invalid file, failing source, day not built, ready.",
  doctor: "curio doctor [--json]\n  Checks the files, the database, claude (never prints a key) and the schedule. Exit 1 only for a failed check; warnings do not fail.",
  version: "curio version\n  Prints the version.",
};

type Parsed = { command: string | undefined; args: string[]; json: boolean; fresh: boolean; dir: string | undefined; help: boolean };

export function parseArgs(argv: string[]): Parsed {
  const out: Parsed = { command: undefined, args: [], json: false, fresh: false, dir: undefined, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--json") out.json = true;
    else if (a === "--fresh") out.fresh = true;
    else if (a === "-h" || a === "--help") out.help = true;
    else if (a === "--dir" || a.startsWith("--dir=")) {
      const v = a === "--dir" ? argv[++i] : a.slice(6);
      if (!v) throw new Usage("--dir needs a folder", "Example: curio up --dir ~/my-reading");
      out.dir = v;
    } else if (a.startsWith("-")) throw new Usage(`Unknown option ${clean(a)}`, "Options: --dir <folder>, --json, --fresh, --help. See: curio --help");
    else if (out.command === undefined) out.command = a;
    else out.args.push(a);
  }
  return out;
}

function say(text: string) {
  console.log(text);
}

function show(value: unknown) {
  say(JSON.stringify(value, null, 2));
}

async function withLock<T>(workspace: string, work: () => Promise<T>): Promise<T> {
  const { openDb } = await import("./db.ts");
  openDb(workspace).close();
  const file = join(workspace, ".curio", "up.lock");
  for (let attempt = 0; ; attempt++) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const pid = Number(readFileSync(file, "utf8"));
      const age = Date.now() - statSync(file).mtimeMs;
      // ponytail: two runs clearing the same stale lock at once can both win; a lock folder or flock if that ever happens
      const beforeBoot = age > uptime() * 1000; // its process number may be someone else's now
      const isStale = pid > 0 ? beforeBoot || !alive(pid) : age > 5000; // a run that lost power leaves it empty
      if (attempt === 0 && isStale) {
        rmSync(file, { force: true });
        continue;
      }
      throw new Busy(`Another curio up is running here (process ${pid > 0 ? pid : "unknown"}).`, `Wait for it. If no such process exists, delete ${file}.`);
    }
  }
  try {
    return await work();
  } finally {
    rmSync(file, { force: true });
  }
}


function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function workspaceOf(p: Parsed): Promise<string> {
  const { findWorkspace } = await import("./workspace.ts");
  return findWorkspace(p.dir ?? process.cwd());
}

/** Runs the day and writes down how it went, so that the page and doctor can say why there is no new one. */
async function up(p: Parsed) {
  const ws = await workspaceOf(p);
  const { saveLastRun } = await import("./last-run.ts");
  try {
    await buildDay(p, ws);
  } catch (e) {
    const known = asUserError(e);
    if (!(known instanceof Busy)) await saveLastRun(ws, clean(known.message, 300));
    throw known;
  }
  await saveLastRun(ws, null);
}

async function buildDay(p: Parsed, ws: string) {
  const { readRules, readSources } = await import("./workspace.ts");
  const rules = readRules(ws);
  const sources = readSources(ws);
  if (!sources.length) throw new UserError(`${join(ws, "sources.txt")} has no feeds`, "Run `curio find <site address>` and paste a line into sources.txt.");
  const result = await withLock(ws, async () => {
    const { openDb } = await import("./db.ts");
    const { localDate, freeze, loadEdition, saveWriteUps, missingWriteUps, canStillWriteUp } = await import("./edition.ts");
    const db = openDb(ws);
    try {
      const now = new Date();
      const date = localDate(now);
      let report: FetchReport | null = null;
      if (p.fresh || !loadEdition(db, date)) {
        const { fetchAll, fillTeasers } = await import("./fetch.ts");
        const { candidates, rank } = await import("./rank.ts");
        report = await fetchAll(db, sources, now);
        const current = new Set(sources.map((s) => s.url));
        const items = candidates(db, now, current, p.fresh);
        if (!items.length && report.fetched + report.unchanged === 0) {
          const why = [...report.failed.map((f) => `${f.name}: ${f.reason}`), ...report.skipped.map((f) => `${bare(f.url)}: ${f.reason}`)];
          throw new UserError("No source answered, so nothing was picked", `Fix or wait for the sources below, then run curio up again.\n${why.map((w) => `  ${clean(w, 160)}`).join("\n")}`);
        }
        const verdicts = rank(items, rules, now);
        await fillTeasers(db, verdicts.filter((v) => v.outcome === "picked").map((v) => v.item));
        freeze(db, date, verdicts, now, p.fresh);
      }
      const unread = loadEdition(db, date)!.picks.filter((k) => !k.writeUp).map((k) => k.item);
      const { fillTranscripts } = await import("./transcript.ts");
      await fillTranscripts(db, unread);
      const { writeUp } = await import("./writeup.ts");
      const { renderSite } = await import("./render/site.ts");
      const writeAndRender = async () => {
        const missing = missingWriteUps(db, date);
        if (missing.length) {
          try {
            const done = await writeUp(missing, loadEdition(db, date)!.picks);
            saveWriteUps(db, date, done.writeUps, done.note, done.day);
          } catch (e) {
            saveWriteUps(db, date, [], clean(e instanceof Error ? e.message : String(e), 200));
          }
        }
        return renderSite(db, ws);
      };
      let site = await writeAndRender();

      const { tellDevices } = await import("./push.ts");
      const untold = await tellDevices(db, loadEdition(db, date)!, new Date()).catch((e) => [asUserError(e).message]);
      for (const why of untold) console.error(`The page is fine, but a device did not get its notification: ${clean(why, 200)}`);

      // Listening takes about as long as the episode, so the page is there first and the summaries join it later.
      const { listen, listenerFrom, toHear } = await import("./listen.ts");
      const listener = listenerFrom(process.env);
      const picks = loadEdition(db, date)!.picks.map((k) => k.item);
      const { now: unheard, tooMuch } = listener && canStillWriteUp(db, date) ? toHear(picks) : { now: [], tooMuch: [] };
      if (tooMuch.length) console.error(`Not listening to ${tooMuch.length} long episode${tooMuch.length === 1 ? "" : "s"}: three hours of sound a day is the most.`);
      if (listener && unheard.length) {
        console.error(`The page is ready. Listening to ${unheard.length} episode${unheard.length === 1 ? "" : "s"} for a summary.`);
        for (const f of await listen(db, unheard, listener)) console.error(`  not heard: ${clean(f.title)}: ${clean(f.reason, 200)}`);
        site = await writeAndRender();
      }
      const { backUp } = await import("./db.ts");
      try {
        backUp(db, ws, now);
      } catch (e) {
        console.error(`The page is fine, but there is no new backup: ${clean(asUserError(e).message, 200)}`);
      }
      return { date, edition: loadEdition(db, date), report, site };
    } finally {
      db.close();
    }
  });
  const { date, edition, report, site } = result;
  if (p.json) return show({ date, picks: edition?.picks.map((k) => ({ id: k.item.id, title: clean(k.item.title), source: clean(k.item.sourceName), why: k.why })) ?? [], leftOut: edition?.leftOut ?? 0, writeUps: edition?.writeUps, writeUpNote: edition?.writeUpNote, fetch: report, files: site.files, site: join(ws, "site") });
  if (report) {
    say(`Fetched ${report.fetched + report.unchanged} feeds (${report.unchanged} unchanged): ${report.newItems} new items.`);
    for (const f of report.failed) say(`  failed: ${clean(f.name)} (${clean(bare(f.url), 120)}): ${clean(f.reason, 120)}`);
    for (const s of report.skipped) say(`  skipped: ${clean(bare(s.url), 120)}: ${clean(s.reason, 120)}`);
  } else say("Today was already picked, so nothing new was picked. Missing write-ups are retried on at most three runs a day. To pick again: curio up --fresh");
  say(`${date}: ${edition?.picks.length ?? 0} picks, ${edition?.leftOut ?? 0} left out. Write-ups: ${edition?.writeUps}${edition?.writeUpNote ? ` (${clean(edition.writeUpNote, 120)})` : ""}.`);
  say(`Built ${site.files} files in ${join(ws, "site")}`);
}

async function openPage(ws: string) {
  const page = join(ws, "site", "index.html");
  if (!existsSync(page)) throw new UserError("There is no page yet", "Run curio up first.");
  const { run } = await import("./programs.ts");
  const { localAddress } = await import("./share.ts");
  const target = localAddress(ws) ?? page; // the shared page has the saved list of all devices
  const opener = { darwin: ["open"], win32: ["explorer.exe"] }[process.platform as string] ?? ["xdg-open"];
  const opened = (await run([...opener, target])).ok || process.platform === "win32"; // explorer answers 1 when all is well
  say(opened ? `Opened ${target}` : `Open this in your browser: ${target}`);
}

async function setup(p: Parsed): Promise<number> {
  if (p.args.length > 1) throw new Usage("setup takes one folder at most", "Example: curio setup ~/curio");
  if (!process.stdin.isTTY) throw new Usage("setup asks questions, so it needs a person at a terminal", "Without one: curio init <dir>, curio find <site>, curio up, curio schedule on. See: curio workflow");
  const { askSetup } = await import("./setup.ts");
  const { workspace, daily, alwaysOn } = await askSetup(p.args[0] ?? p.dir, { ask: (q) => (prompt(q) ?? "").trim(), say, system: process.platform });
  say("\nMaking today's page from what you chose. With summaries this takes a minute or two.");
  let failure: UserError | null = null;
  try {
    await up({ ...p, dir: workspace, json: false, fresh: true });
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    failure = e;
  }
  const { scheduleOn } = await import("./schedule.ts");
  const { keepRunning, shareOn } = await import("./share.ts");
  const steps = [...(alwaysOn ? [() => keepRunning(say)] : []), ...(daily ? [() => scheduleOn(workspace)] : []), ...(alwaysOn && !failure ? [() => shareOn(workspace, say)] : [])];
  for (const step of steps) {
    try {
      say(`\n${await step()}`);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      say(`\n${e.message}.\n${e.hint ?? ""}`);
    }
  }
  if (failure) throw failure;
  say("");
  if (!alwaysOn) await openPage(workspace);
  say(`See it again with: curio open, in the folder ${workspace}\nChange what you get: start Claude there and say "no more crypto" or "add this blog":\n  cd ${workspace} && claude`);
  return EXIT.ok;
}

function verdictLine(v: Verdict) {
  const why = v.outcome === "saved by you" ? "you saved it with curio save, so it is not picked" : v.rule ? `by rules.txt line ${v.rule.line}: ${clean(v.rule.raw, 100)}` : "by no rule, only age and the limits";
  return { id: v.item.id, title: clean(v.item.title), source: clean(v.item.sourceName), outcome: v.outcome, score: Math.round(v.score * 10) / 10, rule: v.rule ? { line: v.rule.line, raw: clean(v.rule.raw, 100) } : null, why };
}

async function explainCommand(p: Parsed) {
  const query = p.args.join(" ").trim();
  if (!query) throw new Usage("explain needs a query", "Give an id prefix, part of a title, a source or a URL: curio explain rust");
  const ws = await workspaceOf(p);
  const { readRules, readSources } = await import("./workspace.ts");
  const rules = readRules(ws);
  const { openDb } = await import("./db.ts");
  const { explain } = await import("./explain.ts");
  const db = openDb(ws);
  let result;
  try {
    result = explain(db, rules, query, new Date(), new Set(readSources(ws).map((s) => s.url)));
  } finally {
    db.close();
  }
  const lines = result.matches.map(verdictLine);
  if (p.json) {
    show({ matches: lines, suggestion: result.suggestion });
    return lines.length ? EXIT.ok : EXIT.problem;
  }
  if (!lines.length) {
    say(`Nothing matches "${clean(query)}". explain looks at items first seen since the last edition. Try an id prefix, a title word, a source name or an address.`);
    return EXIT.problem;
  }
  for (const l of lines) say(`${l.id.slice(0, 8)}  ${l.outcome}  score ${l.score}  ${l.source}: ${l.title}\n          ${l.why}`);
  if (result.suggestion) say(`To change it, a line for rules.txt: ${clean(result.suggestion)}`);
  if (lines.length > 1) say(`${lines.length} items match. Use an id prefix from the first column to see one.`);
}

export async function main(argv: string[]): Promise<number> {
  try {
    const p = parseArgs(argv);
    if (!p.command || p.command === "help") {
      say(HELP);
      return EXIT.ok;
    }
    if (p.help) {
      say(COMMAND_HELP[p.command] ?? HELP);
      return EXIT.ok;
    }
    if (["up", "open", "reference", "version", "workflow", "doctor"].includes(p.command) && p.args.length)
      throw new Usage(`${p.command} takes no argument, found ${clean(p.args[0]!)}`, `To use another folder: curio ${p.command} --dir <folder>. See: curio ${p.command} --help`);
    switch (p.command) {
      case "version":
        say(`curio ${pkg.version}`);
        return EXIT.ok;
      case "init": {
        if (p.args.length !== 1) throw new Usage("init needs one folder", "Example: curio init my-reading");
        const { initWorkspace } = await import("./init.ts");
        const made = initWorkspace(p.args[0]!);
        say(`Made ${p.args[0]} with ${made.join(", ")}.\nNext:\n  cd ${p.args[0]}\n  curio workflow`);
        return EXIT.ok;
      }
      case "find": {
        if (p.args.length !== 1) throw new Usage("find needs one address", "Example: curio find https://example.com");
        const { findFeeds } = await import("./discover.ts");
        const feeds = await findFeeds(p.args[0]!);
        if (p.json) show(feeds.map((f: { url: string; title: string }) => ({ url: f.url, title: clean(f.title) })));
        else for (const f of feeds) say(`${f.url} # ${clean(f.title)}`);
        if (feeds.length) return EXIT.ok;
        if (!p.json) say(`No feed found at ${clean(p.args[0]!, 120)}. Try the address of a post, or add the feed address by hand.`);
        return EXIT.problem;
      }
      case "save": {
        if (p.args.length !== 1) throw new Usage("save needs one address", "Example: curio save https://example.com/blog/a-post --dir ~/curio");
        const ws = await workspaceOf(p);
        const { save } = await import("./save.ts");
        say((await save(ws, p.args[0]!, new Date())).join("\n"));
        return EXIT.ok;
      }
      case "setup":
        return await setup(p);
      case "open":
        await openPage(await workspaceOf(p));
        return EXIT.ok;
      case "schedule": {
        const [state] = p.args;
        if (p.args.length !== 1 || (state !== "on" && state !== "off")) throw new Usage("schedule needs on or off", "Example: curio schedule on --dir ~/curio");
        const { scheduleOn, scheduleOff } = await import("./schedule.ts");
        say(state === "on" ? await scheduleOn(await workspaceOf(p)) : await scheduleOff());
        return EXIT.ok;
      }
      case "share": {
        const [state] = p.args;
        if (p.args.length !== 1 || (state !== "on" && state !== "off")) throw new Usage("share needs on or off", "Example: curio share on --dir ~/curio");
        const { shareOn, shareOff } = await import("./share.ts");
        say(state === "on" ? await shareOn(await workspaceOf(p), say) : await shareOff(say));
        return EXIT.ok;
      }
      case "serve": {
        const port = Number(p.args[0]);
        if (p.args.length !== 1 || !Number.isInteger(port) || port < 1 || port > 65535) throw new Usage("serve needs a port", "Example: curio serve 8090 --dir ~/curio");
        const { servePages } = await import("./share.ts");
        say(`Serving on ${servePages(await workspaceOf(p), port).url}, for this machine only. Stop it with Ctrl+C.`);
        return new Promise(() => {});
      }
      case "up":
        await up(p);
        return EXIT.ok;
      case "keep": {
        const query = p.args.join(" ").trim();
        if (!query) throw new Usage("keep needs a pick", "Example: curio keep 2, or: curio keep lighthouse");
        const ws = await workspaceOf(p);
        const { openDb } = await import("./db.ts");
        const { keep } = await import("./keep.ts");
        const db = openDb(ws);
        try {
          say(keep(db, ws, query, new Date()));
        } finally {
          db.close();
        }
        return EXIT.ok;
      }
      case "explain":
        return (await explainCommand(p)) ?? EXIT.ok;
      case "reference": {
        const { reference } = await import("./rules.ts");
        say(reference());
        return EXIT.ok;
      }
      case "workflow": {
        say((await workflow(p.dir ?? process.cwd(), new Date())).text);
        return EXIT.ok;
      }
      case "doctor": {
        const { doctor } = await import("./doctor.ts");
        const checks = await doctor(p.dir ?? process.cwd(), new Date());
        if (p.json) show(checks);
        else for (const c of checks) say(`${c.status.padEnd(4)}  ${c.name.padEnd(18)} ${clean(c.detail, 200)}`);
        return checks.some((c) => c.status === "fail") ? EXIT.problem : EXIT.ok;
      }
      default:
        throw new Usage(`Unknown command "${clean(p.command)}"`, "Commands: setup, init, find, save, up, open, schedule, share, serve, keep, explain, reference, workflow, doctor, version. See: curio --help");
    }
  } catch (error) {
    const e = asUserError(error);
    console.error(`curio: ${e.message}${e.hint ? "\n" + e.hint : ""}`);
    return e instanceof Busy ? EXIT.busy : e instanceof Usage ? EXIT.usage : EXIT.problem;
  }
}

if (import.meta.main) {
  (await import("./settings.ts")).loadSettings();
  process.exit(await main(Bun.argv.slice(2)));
}
