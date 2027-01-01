// Builds curio for every system it supports, or only the ones named: bun run build linux-x64
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";

// "baseline" also runs on processors from before 2013.
const TARGETS: Record<string, string> = {
  "linux-x64": "bun-linux-x64-baseline",
  "linux-arm64": "bun-linux-arm64",
  "linux-x64-musl": "bun-linux-x64-musl-baseline",
  "linux-arm64-musl": "bun-linux-arm64-musl",
  "darwin-x64": "bun-darwin-x64-baseline",
  "darwin-arm64": "bun-darwin-arm64",
  "windows-x64": "bun-windows-x64-baseline",
};

const root = join(import.meta.dir, "..");
const names = Bun.argv.slice(2).length ? Bun.argv.slice(2) : Object.keys(TARGETS);
mkdirSync(join(root, "dist"), { recursive: true });
let sums = "";
for (const name of names) {
  const target = TARGETS[name];
  if (!target) throw new Error(`Unknown system "${name}". Known: ${Object.keys(TARGETS).join(", ")}`);
  const file = `curio-${name}${name.startsWith("windows") ? ".exe" : ""}`;
  // Without these two a folder that holds a bunfig.toml or an .env could run code in curio, or change its settings.
  await $`bun build --compile --no-compile-autoload-bunfig --no-compile-autoload-dotenv --minify --target=${target} src/cli.ts --outfile dist/${file}`.cwd(root).quiet();
  sums += `${new Bun.CryptoHasher("sha256").update(await Bun.file(join(root, "dist", file)).bytes()).digest("hex")}  ${file}\n`;
  console.log(`dist/${file}`);
}
await Bun.write(join(root, "dist", "SHA256SUMS"), sums);
