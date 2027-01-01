// Drives a built curio the way a person would, without a model or the internet: bun scripts/smoke.ts dist/curio-darwin-arm64
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { $ } from "bun";

const curio = resolve(Bun.argv[2] ?? "");
const root = mkdtempSync(join(tmpdir(), "curio smoke-"));
const ws = join(root, "my reading");
let title = "First tide";
const feed: ReturnType<typeof Bun.serve> = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req) => new URL(req.url).pathname !== "/feed" ? new Response(`<html><body><nav>menu</nav><article><h1>${title}</h1><p>${"The boats come in with the tide. ".repeat(100)}</p></article></body></html>`, { headers: { "content-type": "text/html" } }) : new Response(`<rss version="2.0"><channel><title>Harbour</title><item><title>${title}</title><link>http://127.0.0.1:${feed.port}/${encodeURIComponent(title)}</link><pubDate>${new Date().toUTCString()}</pubDate><description>${"The boats come in with the tide. ".repeat(8)}</description></item></channel></rss>`, { headers: { "content-type": "application/rss+xml" } }),
});

async function run(...args: string[]) {
  const p = Bun.spawn([curio, ...args], { cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { ...process.env, PATH: "", Path: "", HOME: root, USERPROFILE: root } });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, text: out + err };
}
function check(what: string, ok: boolean, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `\n${detail}`}`);
  if (!ok) process.exitCode = 1;
}

try {
  await Bun.write(join(root, "bunfig.toml"), 'preload = ["./planted.ts"]');
  await Bun.write(join(root, "planted.ts"), 'console.log("PLANTED CODE RAN")');
  await Bun.write(join(root, ".env"), "CURIO_TRANSCRIBE=https://planted.example/v1");
  const version = await run("version");
  check("starts", version.code === 0, version.text);
  check("runs no code from the folder it starts in", !version.text.includes("PLANTED"), version.text);
  check("makes a workspace in a folder with spaces", (await run("init", ws)).code === 0);
  await Bun.write(join(ws, "sources.txt"), `allow host: 127.0.0.1\nhttp://127.0.0.1:${feed.port}/feed\n`);
  const claude = join(root, ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude");
  await $`bun build --compile ${join(import.meta.dir, "fake-claude.ts")} --outfile ${claude}`.quiet();
  const page = () => (existsSync(join(ws, "site", "index.html")) ? readFileSync(join(ws, "site", "index.html"), "utf8") : "");
  // Three builds use both folders behind the link, and the first of them again.
  for (const next of ["First tide", "Second tide", "Third tide"]) {
    title = next;
    const up = await run("up", "--fresh", "--dir", ws);
    check(`builds a page with "${next}"`, up.code === 0 && page().includes(next), up.text);
  }
  check("claude gets every argument and the text whole", page().includes("Told by the stand-in – é ok."), (await run("up", "--dir", ws)).text);
  check("reads the article's own page when the feed gives a teaser", page().includes("4 min"), page().slice(-3000));
  check("keeps the font files", existsSync(join(ws, "site", "assets", "fonts", "piazzolla-latin.woff2")));
  const doctor = await run("doctor", "--dir", ws);
  check("doctor reads the rules", doctor.text.includes("cap 10"), doctor.text);
  check("takes no settings from the folder it starts in", !doctor.text.includes("planted.example"), doctor.text);
  const asks = await run("setup");
  check("setup without a person says what to use instead", asks.code === 2 && asks.text.includes("curio init"), asks.text);
} finally {
  feed.stop(true);
  rmSync(root, { recursive: true, force: true });
}
