import type { Database } from "bun:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { editionDates, loadEdition, localDate } from "./edition.ts";
import { UserError } from "./types.ts";
import { clean } from "./workflow.ts";

const FILE = "kept.txt";
const HEAD = "# What you kept, one a line. curio keep adds to it; take a line out whenever you like.\n";

export function keep(db: Database, workspace: string, query: string, now: Date): string {
  const today = loadEdition(db, localDate(now));
  const place = /^\d{1,2}$/.test(query) ? today?.picks.find((p) => p.position === Number(query)) : undefined;
  const found = place ? [place] : editionDates(db).flatMap((date) => loadEdition(db, date)!.picks).filter((p) => p.item.title.toLowerCase().includes(query.toLowerCase()));
  const picks = [...new Map(found.map((p) => [p.item.id, p])).values()];
  if (!picks.length) throw new UserError(`No pick matches "${clean(query)}"`, `Use ${today?.picks.length ? `its place on today's page, 1 to ${today.picks.length}, or ` : ""}a piece of the title.`);
  if (picks.length > 1) throw new UserError(`${picks.length} picks match "${clean(query)}"`, `Use more of the title:\n${picks.slice(0, 10).map((p) => `  ${clean(p.item.title)}`).join("\n")}`);
  const { url, title, sourceName } = picks[0]!.item;
  const file = join(workspace, FILE);
  const before = existsSync(file) ? readFileSync(file, "utf8") : HEAD;
  if (before.split("\n").some((line) => line.split(" # ")[0] === url)) return `Already in ${FILE}: ${clean(title)}`;
  writeFileSync(file, `${before.trimEnd()}\n${url} # ${clean(title, 200)} (${clean(sourceName)}, ${localDate(now)})\n`);
  return `Kept in ${FILE}: ${clean(title)}`;
}
