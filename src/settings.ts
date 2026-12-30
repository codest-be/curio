import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Outside the workspace, so a key never sits next to files a person may share. The systemd unit reads the same file. */
export const settingsFile = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "curio", "env");

export function parseSettings(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

/** Puts the file's settings in the environment. What is set there already wins. */
export function loadSettings(): void {
  const file = settingsFile();
  if (!existsSync(file)) return;
  for (const [name, value] of Object.entries(parseSettings(readFileSync(file, "utf8")))) if (value) process.env[name] ??= value;
}

export function addSettings(values: Record<string, string>): string {
  const file = settingsFile();
  mkdirSync(dirname(file), { recursive: true });
  const before = existsSync(file) ? `${readFileSync(file, "utf8").trimEnd()}\n` : "";
  writeFileSync(file, before + Object.entries(values).map(([name, value]) => `${name}=${value}\n`).join(""), { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

export const othersCanReadSettings = () => process.platform !== "win32" && existsSync(settingsFile()) && (statSync(settingsFile()).mode & 0o077) !== 0;
