import { Database } from "bun:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LastRun } from "./types.ts";

const fileOf = (workspace: string) => join(workspace, ".curio", "last-run.json");

export function lastRun(workspace: string): LastRun | null {
  try {
    return JSON.parse(readFileSync(fileOf(workspace), "utf8")) as LastRun;
  } catch {
    return null;
  }
}

/** `trouble` is null when all went well. A failed run also puts its reason on the page, when it still can. */
export async function saveLastRun(workspace: string, trouble: string | null): Promise<void> {
  const run: LastRun = { at: new Date().toISOString(), ok: trouble === null, reason: trouble ?? "" };
  try {
    writeFileSync(fileOf(workspace), JSON.stringify(run));
    const file = join(workspace, ".curio", "db.sqlite");
    if (run.ok || !existsSync(file) || existsSync(join(workspace, ".curio", "up.lock"))) return; // the run that holds the lock builds the page itself
    const db = new Database(file, { readonly: true });
    try {
      await (await import("./render/site.ts")).renderSite(db, workspace, run);
    } finally {
      db.close();
    }
  } catch {} // the failure itself is what the person has to see, not this
}
