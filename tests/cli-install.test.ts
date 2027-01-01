import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

const SCRIPT = join(import.meta.dir, "..", "install.sh");

function release(binary: string, sums?: string) {
  const dir = mkdtempSync(join(tmpdir(), "curio-rel-"));
  writeFileSync(join(dir, "curio-linux-x64"), binary);
  const hash = createHash("sha256").update(binary).digest("hex");
  writeFileSync(join(dir, "SHA256SUMS"), sums ?? `${hash}  curio-linux-x64\n`);
  return dir;
}

function install(base: string, home: string, system = "Linux", programs: Record<string, string> = {}) {
  const shim = mkdtempSync(join(tmpdir(), "curio-shim-"));
  for (const [name, script] of Object.entries(programs)) writeFileSync(join(shim, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  writeFileSync(join(shim, "uname"), `#!/bin/sh\n[ "$1" = "-m" ] && echo x86_64 || echo ${system}\n`);
  chmodSync(join(shim, "uname"), 0o755);
  mkdirSync(join(home, "bin"), { recursive: true });
  const p = Bun.spawnSync(["sh", SCRIPT], {
    env: { PATH: `${shim}:/usr/bin:/bin`, HOME: home, SHELL: "/bin/zsh", INSTALL_DIR: join(home, "bin"), CURIO_REPO: "o/curio", CURIO_VERSION: "v0.0.0", CURIO_DOWNLOAD_BASE: `file://${base}` },
  });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

const FAKE = "#!/bin/sh\necho curio 0.0.0\n";

test("installs a checked binary, twice over itself, and prints the plugin lines without claude", () => {
  const home = mkdtempSync(join(tmpdir(), "curio-home-"));
  const base = release(FAKE);
  const first = install(base, home);
  expect(first.code).toBe(0);
  expect(first.out).toContain("claude plugin marketplace add o/curio");
  expect(first.out).toContain("claude plugin install curio@curio");
  expect(Bun.spawnSync([join(home, "bin", "curio"), "version"]).stdout.toString()).toBe("curio 0.0.0\n");
  expect(install(base, home).code).toBe(0);
});

test("a plain folder works as the place to download from", () => {
  const base = release(FAKE);
  const p = Bun.spawnSync(["sh", SCRIPT], { env: { PATH: `${process.env.PATH}`, HOME: mkdtempSync(join(tmpdir(), "curio-home-")), CURIO_REPO: "o/curio", CURIO_VERSION: "v0", CURIO_DOWNLOAD_BASE: base } });
  expect(p.stderr.toString()).not.toContain("URL rejected");
});

test("a wrong checksum installs nothing", () => {
  const home = mkdtempSync(join(tmpdir(), "curio-home-"));
  const r = install(release(FAKE, `${"0".repeat(64)}  curio-linux-x64\n`), home);
  expect(r.code).toBe(1);
  expect(r.err).toContain("Checksum mismatch");
  expect(existsSync(join(home, "bin", "curio"))).toBe(false);
});

test("a binary that does not run installs nothing", () => {
  const home = mkdtempSync(join(tmpdir(), "curio-home-"));
  const r = install(release("#!/bin/sh\nexit 3\n"), home);
  expect(r.code).toBe(1);
  expect(existsSync(join(home, "bin", "curio"))).toBe(false);
});

test("each system asks for its own file, and an unknown one is refused with a way out", () => {
  const home = () => mkdtempSync(join(tmpdir(), "curio-home-"));
  expect(install(release(FAKE), home(), "Darwin").err).toContain("curio-darwin-");
  const r = install(release(FAKE), home(), "MINGW64_NT");
  expect(r.code).toBe(1);
  expect(r.err).toContain("install.ps1");
});

test("adds the folder to the PATH of zsh once", () => {
  const home = mkdtempSync(join(tmpdir(), "curio-home-"));
  const base = release(FAKE);
  install(base, home);
  install(base, home);
  expect(readFileSync(join(home, ".zshrc"), "utf8").match(/export PATH/g)).toHaveLength(1);
});

test("a second install is an update: the skill and the shared page follow, and nothing is asked or added again", () => {
  const home = mkdtempSync(join(tmpdir(), "curio-home-"));
  const log = join(home, "calls");
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  const programs = { claude: `echo "claude $*" >> "${log}"`, systemctl: `echo "systemctl $*" >> "${log}"` };
  expect(install(release(FAKE), home, "Linux", programs).out).toContain("curio setup");
  expect(calls()).toBe("claude plugin marketplace add o/curio\nclaude plugin install curio@curio\n");
  writeFileSync(log, "");

  const next = install(release("#!/bin/sh\necho curio 0.0.1\n"), home, "Linux", programs);
  expect(next.code).toBe(0);
  expect(next.out).toContain("Updated.");
  expect(Bun.spawnSync([join(home, "bin", "curio"), "version"]).stdout.toString()).toBe("curio 0.0.1\n");
  expect(calls()).toBe("claude plugin marketplace update curio\nclaude plugin update curio@curio\nsystemctl --user is-active --quiet curio-web\nsystemctl --user restart curio-web\n");

  const broken = install(release(FAKE), home, "Linux", { claude: "exit 1", systemctl: "exit 3" }); // no skill, nothing shared
  expect(broken.code).toBe(0);
  expect(broken.out).toContain("The Claude skill is not updated");
  expect(broken.out).not.toContain("Restarted");
});
