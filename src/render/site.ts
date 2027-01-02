import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readlinkSync, renameSync, rmdirSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { editionDates, loadEdition } from "../edition";
import { UserError, type Edition, type LastRun } from "../types";
import { fonts, manifest, notify, player, script, touchIcon, worker } from "./assets";
import { renderPages } from "./pages";

/** The folder a link points at, or null when this is no link. */
function targetOf(path: string): string | null {
  try {
    return basename(readlinkSync(path));
  } catch {
    return null;
  }
}

// Never recursive: that could empty the folder behind the link.
function removeLink(path: string) {
  try {
    unlinkSync(path);
  } catch {
    rmdirSync(path);
  }
}

// Builds into one of two folders and points the site symlink at it with a single rename, so a reader never sees half a site or none.
// On Windows a link cannot replace another, so there the page is gone for a moment.
export async function renderSite(db: Database, workspace: string, trouble: LastRun | null = null): Promise<{ files: number }> {
  const editions = editionDates(db).map((date) => loadEdition(db, date)).filter((e): e is Edition => e !== null);
  const files: Record<string, string | Uint8Array> = { ...renderPages(editions, trouble), "assets/saved.js": script, "assets/player.js": player, "assets/notify.js": notify, "sw.js": worker, "assets/manifest.json": manifest, "assets/apple-touch-icon.png": await Bun.file(touchIcon).bytes() };
  for (const [name, path] of Object.entries(fonts)) files[`assets/fonts/${name}`] = await Bun.file(path).bytes();

  const site = join(workspace, "site");
  const live = targetOf(site);
  if (live === null && existsSync(site)) throw new UserError(`${site} is a folder, and Curio needs that name for a link`, "Move it somewhere else, then run curio up again.");
  const folder = live === ".site-a" ? ".site-b" : ".site-a";
  const next = join(workspace, folder);
  rmSync(next, { recursive: true, force: true });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(next, path)), { recursive: true });
    await Bun.write(join(next, path), content);
  }
  const link = join(workspace, ".site-link");
  if (targetOf(link) !== null) removeLink(link);
  if (process.platform === "win32") {
    symlinkSync(next, link, "junction"); // needs no administrator, but holds the whole path and cannot replace another
    if (live !== null) removeLink(site);
  } else symlinkSync(folder, link);
  renameSync(link, site);
  return { files: Object.keys(files).length };
}
