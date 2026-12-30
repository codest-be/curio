import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { claudeProgram, run } from "./programs.ts";
import { UserError } from "./types.ts";

// The second run retries what the first could not do: no network yet, or Claude was busy.
const TIMES = [{ hour: 6, minute: 30 }, { hour: 12, minute: 30 }];
export const MINE = "Made by `curio schedule on`";
const LABEL = "curio.daily";
const TASK = "Curio";

export type Job = { curio: string; workspace: string; path: string; zone?: string };

const two = (n: number) => String(n).padStart(2, "0");
const unitText = (s: string) => `"${s.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%")}"`;
export const unitArg = (s: string) => unitText(s).replaceAll("$", "$$$$");
const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const psText = (s: string) => `'${s.replace(/['‘’‚‛]/g, "$&$&")}'`;

export const systemdUnits = ({ curio, workspace, path, zone }: Job) => ({
  "curio.service": `# ${MINE}
[Unit]
Description=Build today's Curio page

[Service]
Type=oneshot
ExecStart=${unitArg(curio)} up --dir ${unitArg(workspace)}
Environment=${unitText(`PATH=${path}`)}${zone ? `\nEnvironment=TZ=${zone}` : ""}
EnvironmentFile=-%h/.config/curio/env
TimeoutStartSec=6h
Nice=10
MemoryMax=4G
`,
  "curio.timer": `# ${MINE}
[Unit]
Description=Build the Curio page every morning

[Timer]
${TIMES.map((t) => `OnCalendar=*-*-* ${two(t.hour)}:${two(t.minute)}:00${zone ? ` ${zone}` : ""}`).join("\n")}
Persistent=true

[Install]
WantedBy=timers.target
`,
});

export const launchdPlist = ({ curio, workspace, path }: Job) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${MINE} -->
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${[curio, "up", "--dir", workspace].map((a) => `<string>${xml(a)}</string>`).join("")}</array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(path)}</string></dict>
  <key>StartCalendarInterval</key>
  <array>${TIMES.map((t) => `<dict><key>Hour</key><integer>${t.hour}</integer><key>Minute</key><integer>${t.minute}</integer></dict>`).join("")}</array>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${xml(join(workspace, ".curio", "schedule.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(workspace, ".curio", "schedule.log"))}</string>
</dict>
</plist>
`;

// conhost --headless keeps a console window from flashing up in the middle of the person's work.
export const windowsTask = ({ curio, workspace }: Job) => `$ErrorActionPreference = 'Stop'
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ${psText(`--headless "${curio}" up --dir "${workspace.replace(/\\$/, "\\\\")}"`)}
$triggers = @(${TIMES.map((t) => `(New-ScheduledTaskTrigger -Daily -At '${two(t.hour)}:${two(t.minute)}')`).join(", ")})
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
$old = Get-ScheduledTask -TaskName '${TASK}' -ErrorAction SilentlyContinue
if ($old -and $old.Description -ne '${MINE}') { throw 'there is already a task called ${TASK} that curio did not make' }
Register-ScheduledTask -TaskName '${TASK}' -Description '${MINE}' -Action $action -Trigger $triggers -Settings $settings -Force | Out-Null
`;

const shellArg = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
export const cronLine = ({ curio, workspace, path }: Job) => `30 6,12 * * * PATH=${shellArg(path)} ${shellArg(curio)} up --dir ${shellArg(workspace)}`.replaceAll("%", "\\%");

const powershell = (script: string) => run(["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")]);
export const unitDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user");
const plistFile = () => join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const domain = () => `gui/${userInfo().uid}`;

export function refuseForeign(files: string[]) {
  for (const f of files)
    if (existsSync(f) && !readFileSync(f, "utf8").includes(MINE))
      throw new UserError(`${f} was not made by curio, so it stays as it is`, "Remove it yourself if you want curio to manage the schedule.");
}

export async function must(cmd: string[]) {
  const r = await run(cmd);
  if (!r.ok) throw new UserError(`${cmd.slice(0, 3).join(" ")} failed: ${(r.err || r.out).slice(0, 300)}`, "Nothing runs by itself yet. `curio up` still works by hand.");
}

export function installedCurio(): string {
  if (/^bun(\.exe)?$/i.test(basename(process.execPath))) throw new UserError("This needs the installed curio, not a run from the source", "Build and install it first (see the README), then try again.");
  return process.execPath;
}

/** The zone a person set for Curio, for a machine whose own clock runs on another one. */
export const isZone = (name: string) => {
  try {
    return /^[A-Za-z]/.test(name) && !!new Intl.DateTimeFormat("en", { timeZone: name });
  } catch {
    return false;
  }
};

export async function scheduleOn(workspace: string): Promise<string> {
  const curio = installedCurio();
  const zone = process.env.TZ && isZone(process.env.TZ) ? process.env.TZ : undefined;
  const claude = claudeProgram();
  const usual = [join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
  const job = { curio, workspace, path: [...new Set([...(claude === "claude" ? [] : [dirname(claude)]), ...usual])].join(":"), zone };
  const when = `Curio now runs every day at ${TIMES.map((t) => `${two(t.hour)}:${two(t.minute)}`).join(" and ")} (${Intl.DateTimeFormat().resolvedOptions().timeZone} time)`;
  const off = "Stop it with: curio schedule off";

  if (process.platform === "win32") {
    const r = await powershell(windowsTask(job));
    if (!r.ok) throw new UserError(`Windows did not accept the scheduled task: ${r.err.slice(0, 300)}`, "Nothing runs by itself yet. `curio up` still works by hand.");
    return `${when}, or as soon as you are back.\n${off}`;
  }
  if (process.platform === "darwin") {
    const file = plistFile();
    refuseForeign([file]);
    mkdirSync(dirname(file), { recursive: true });
    mkdirSync(join(workspace, ".curio"), { recursive: true });
    writeFileSync(file, launchdPlist(job));
    await run(["launchctl", "bootout", `${domain()}/${LABEL}`]);
    for (let i = 0; i < 20 && (await isScheduled()); i++) await Bun.sleep(250); // the old job takes a moment to go
    await must(["launchctl", "bootstrap", domain(), file]);
    return `${when}, or as soon as this Mac wakes up.\n${off}`;
  }
  if (!(await run(["systemctl", "--user", "show-environment"])).ok)
    throw new UserError("This machine has no systemd for your user, so curio cannot set the schedule", `With cron, add this line with crontab -e:\n${cronLine(job)}`);
  const units = systemdUnits(job);
  refuseForeign(Object.keys(units).map((n) => join(unitDir(), n)));
  mkdirSync(unitDir(), { recursive: true });
  for (const [name, text] of Object.entries(units)) writeFileSync(join(unitDir(), name), text);
  await must(["systemctl", "--user", "daemon-reload"]);
  await must(["systemctl", "--user", "enable", "--now", "curio.timer"]);
  const { lingers } = await import("./share.ts");
  const alone = (await lingers()) ? "" : `\nIt runs while you are logged in. For a machine that runs without you: sudo loginctl enable-linger ${userInfo().uid}`;
  return `${when}, or as soon as this machine is on again.${alone}\n${off}`;
}

export async function scheduleOff(): Promise<string> {
  const done = "Curio no longer runs by itself. Your pages and files stay.";
  if (process.platform === "win32") {
    const r = await powershell(`$t = Get-ScheduledTask -TaskName '${TASK}' -ErrorAction Stop; if ($t.Description -ne '${MINE}') { exit 1 }; $t | Unregister-ScheduledTask -Confirm:$false -ErrorAction Stop`);
    return r.ok ? done : "There was no schedule.";
  }
  const files = process.platform === "darwin" ? [plistFile()] : ["curio.service", "curio.timer"].map((n) => join(unitDir(), n));
  if (!files.some((f) => existsSync(f))) return "There was no schedule.";
  refuseForeign(files);
  if (process.platform === "darwin") await run(["launchctl", "bootout", `${domain()}/${LABEL}`]);
  else await run(["systemctl", "--user", "disable", "--now", "curio.timer"]);
  for (const f of files) rmSync(f, { force: true });
  if (process.platform === "linux") await run(["systemctl", "--user", "daemon-reload"]);
  return done;
}

export async function isScheduled(): Promise<boolean> {
  if (process.platform === "win32") return (await powershell(`Get-ScheduledTask -TaskName '${TASK}' -ErrorAction Stop`)).ok;
  if (process.platform === "darwin") return (await run(["launchctl", "print", `${domain()}/${LABEL}`])).ok;
  return (await run(["systemctl", "--user", "is-active", "curio.timer"])).ok;
}
