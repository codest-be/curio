import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const WINDOWS = process.platform === "win32";

/** Claude's own installer always uses ~/.local/bin, which a scheduled run may not have on its PATH. */
export function claudeProgram(): string {
  const found = Bun.which("claude", process.env.PATH === undefined ? undefined : { PATH: process.env.PATH }); // without this it uses the PATH from when curio started
  if (found && (!WINDOWS || /\.exe$/i.test(found))) return found; // a .cmd would garble the quotes in our arguments
  const usual = join(homedir(), ".local", "bin", WINDOWS ? "claude.exe" : "claude");
  return existsSync(usual) ? usual : "claude";
}

/** For a program that has no business with a key: the browser, ffmpeg, systemctl. */
export const withoutKeys = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/_(KEY|TOKEN)$/i.test(name)));

export async function run(cmd: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  try {
    const p = Bun.spawn(cmd, { env: withoutKeys(), stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { ok: code === 0, out: out.trim(), err: err.trim() };
  } catch (e) {
    return { ok: false, out: "", err: e instanceof Error ? e.message : String(e) };
  }
}
