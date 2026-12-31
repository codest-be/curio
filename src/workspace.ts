import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseRules, parseSources } from "./rules.ts";
import { UserError, type Rules, type Source } from "./types.ts";

export function findWorkspace(from: string = process.cwd()): string {
  let dir = resolve(from);
  if (!existsSync(dir)) throw new UserError(`The folder ${dir} does not exist.`, `Check the path, or make it with: curio init ${from}`);
  for (;;) {
    if (existsSync(join(dir, "sources.txt")) && existsSync(join(dir, "rules.txt"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) {
      throw new UserError(
        `No reading folder found from ${resolve(from)} upwards (needs sources.txt and rules.txt).`,
        "Run `curio init <dir>` to make one, or cd into the folder you made.",
      );
    }
    dir = parent;
  }
}

function read(dir: string, name: string): string {
  const file = join(dir, name);
  try {
    return readFileSync(file, "utf8");
  } catch {
    throw new UserError(`Cannot read ${file}.`, `Run \`curio init ${dir}\` or create the file.`);
  }
}

export const readSources = (dir: string): Source[] => parseSources(read(dir, "sources.txt"), "sources.txt");
export const readRules = (dir: string): Rules => parseRules(read(dir, "rules.txt"), "rules.txt");
