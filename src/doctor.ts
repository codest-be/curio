import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { openDb } from "./db.ts";
import { claudeProgram, run } from "./programs.ts";
import { isScheduled } from "./schedule.ts";
import { othersCanReadSettings, settingsFile } from "./settings.ts";
import { lingers } from "./share.ts";
import { UserError } from "./types.ts";

export type Check = { name: string; status: "ok" | "warn" | "fail"; detail: string };

export async function doctor(from: string | undefined, now: Date): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (name: string, status: Check["status"], detail: string) => checks.push({ name, status, detail });
  const { findWorkspace, readRules, readSources } = await import("./workspace.ts");

  let dir: string | null = null;
  try {
    dir = findWorkspace(from);
    add("workspace", "ok", dir);
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    add("workspace", "warn", `${e.message}${e.hint ? " " + e.hint : ""}`);
  }

  if (dir) {
    try {
      const rules = readRules(dir);
      add("rules.txt", "ok", `cap ${rules.cap}, ${rules.rules.length} rules`);
    } catch (e) {
      add("rules.txt", "fail", e instanceof Error ? e.message : String(e));
    }
    try {
      const n = readSources(dir).length;
      add("sources.txt", n ? "ok" : "warn", n ? `${n} sources` : "no sources yet: run curio find <site>");
    } catch (e) {
      add("sources.txt", "fail", e instanceof Error ? e.message : String(e));
    }
    try {
      const db = openDb(dir);
      const last = db.query("select built_at from editions order by date desc limit 1").get() as { built_at: string } | null;
      db.close();
      const hours = last ? (now.getTime() - new Date(last.built_at).getTime()) / 36e5 : null;
      add("database", "ok", join(dir, ".curio", "db.sqlite"));
      add("last build", hours === null ? "warn" : hours > 26 ? "warn" : "ok", hours === null ? "never built: run curio up" : `${Math.round(hours)} h ago${hours > 26 ? " (the page shows a stale banner after 26 h)" : ""}`);
    } catch (e) {
      add("database", "fail", e instanceof Error ? e.message : String(e));
    }
    add("site folder", existsSync(join(dir, "site", "index.html")) ? "ok" : "warn", join(dir, "site"));
  }

  const { claudeReady } = await import("./writeup.ts");
  const claude = await claudeReady();
  add("claude", claude.ok ? "ok" : "warn", claude.ok ? claude.detail : `${claude.detail}. Without it the page shows teasers only.`);
  if (claude.ok) {
    const { FLAGS } = await import("./writeup.ts");
    const help = (await run([claudeProgram(), "--help"])).out;
    const missing = FLAGS.filter((f) => f.startsWith("--") && f.length < 40 && !help.includes(f));
    add("claude flags", missing.length ? "warn" : "ok", missing.length ? `this claude no longer lists ${missing.join(", ")}: update curio or claude` : "every flag curio uses is listed");
  }
  add("ANTHROPIC_API_KEY", "ok", process.env.ANTHROPIC_API_KEY ? "set (claude uses it instead of your sign-in)" : "not set (claude uses your sign-in)");

  const { describeListener, listenerFrom } = await import("./listen.ts");
  try {
    const listener = listenerFrom(process.env);
    add("listening", "ok", listener ? `to podcasts without a transcript, through ${describeListener(listener)}` : "off: see docs/listen.md");
  } catch {
    add("listening", "fail", `CURIO_TRANSCRIBE is not an address or a program: see ${settingsFile()}`);
  }
  const { captionsOn } = await import("./transcript.ts");
  add("youtube captions", "ok", captionsOn() ? "on" : "off, so videos show their description");
  if (othersCanReadSettings()) add("settings file", "warn", `others on this machine can read it. Run: chmod 600 ${settingsFile()}`);

  const daily = await isScheduled();
  add("schedule", daily ? "ok" : "warn", daily ? "runs every day" : "does not run by itself: run curio schedule on");
  if (daily && process.platform === "linux") {
    const linger = await lingers();
    add("linger", linger ? "ok" : "warn", linger ? "on" : `off: the schedule stops when you log out. Run: sudo loginctl enable-linger ${userInfo().uid}`);
  }
  return checks;
}
