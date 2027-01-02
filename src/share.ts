import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join, resolve, sep } from "node:path";
import { openDb } from "./db.ts";
import { guardedFetch } from "./net.ts";
import { addDevice, asDevice, publicKey, removeDevice } from "./push.ts";
import { run, withoutKeys } from "./programs.ts";
import { installedCurio, MINE, must, refuseForeign, unitArg, unitDir } from "./schedule.ts";
import { heard, setHeard } from "./progress.ts";
import { playedItems, savedItems, setSaved } from "./saved.ts";
import { UserError } from "./types.ts";

const UNIT = "curio-web.service";
const LOCAL_PORT = 8090;
const TAILNET_PORT = 8443;

export type ServeStatus = { TCP?: Record<string, unknown>; Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>; AllowFunnel?: Record<string, boolean> };

/** The saved list, what was played, and how far. Only PUT and DELETE change them: a browser never sends those for another website without asking here first, and that is refused. */
function answer(workspace: string, method: string, [, list, id, at]: RegExpExecArray): Response {
  const headers = { "cache-control": "no-store" };
  const allowed = id === undefined ? ["GET"] : list === "saved" ? ["PUT", "DELETE"] : ["PUT"];
  if (!allowed.includes(method)) return new Response(null, { status: 405 });
  try {
    const db = openDb(workspace);
    try {
      if (id === undefined) return Response.json(list === "saved" ? savedItems(db) : list === "history" ? playedItems(db) : heard(db), { headers });
      const known = list === "saved" ? setSaved(db, id, method === "PUT", new Date()) : setHeard(db, id, at === "done" ? at : Number(at), new Date());
      return new Response(null, { status: known ? 204 : 404, headers });
    } finally {
      db.close();
    }
  } catch (e) {
    console.error(`${list}: ${e instanceof Error ? e.message : String(e)}`);
    return new Response(null, { status: 500 }); // never 404: the page would take that for a server without a list
  }
}

/** Which devices get a notification. Like the saved list, only PUT and DELETE change it. */
async function notifications(workspace: string, req: Request, post: typeof guardedFetch): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  if (!["GET", "PUT", "DELETE"].includes(req.method)) return new Response(null, { status: 405 });
  try {
    const device = req.method === "GET" ? null : asDevice(await req.json().catch(() => null));
    if (req.method !== "GET" && !device) return new Response(null, { status: 400 });
    const db = openDb(workspace);
    try {
      if (!device) return Response.json({ key: publicKey(db) }, { headers });
      if (req.method === "DELETE") return removeDevice(db, device.endpoint), new Response(null, { status: 204, headers });
      const { status, problem } = await addDevice(db, device, new Date(), post);
      if (problem) console.error(`notifications: ${problem}`);
      return new Response(problem || null, { status, headers });
    } finally {
      db.close();
    }
  } catch (e) {
    console.error(`notifications: ${e instanceof Error ? e.message : String(e)}`);
    return new Response(null, { status: 500 });
  }
}

/** A page that a rebound domain name shows in your browser would count as this one. Only this machine, an address, or a tailnet name may ask. */
const ownName = (host: string | null) => {
  const name = (host ?? "").replace(/:\d+$/, "");
  return name.startsWith("[") || !name.includes(".") || /^\d+(\.\d+){3}$/.test(name) || name.endsWith(".ts.net");
};

/** The site folder, the saved list and the places in episodes, on this machine only. The link is followed on every request, so a new page shows at once. */
export function servePages(workspace: string, port: number, post = guardedFetch) {
  const missing = () => new Response("There is nothing here.", { status: 404 });
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    maxRequestBodySize: 10_000, // only a device's address and keys come in
    idleTimeout: 60, // the first message to a device goes out while the page waits
    fetch(req) {
      if (!ownName(req.headers.get("host"))) return new Response("This page answers only on this machine and your tailnet.", { status: 421 });
      const { pathname } = new URL(req.url);
      const asked = /^\/api\/(saved)(?:\/([\w-]+))?$/.exec(pathname) ?? /^\/api\/(history)$/.exec(pathname) ?? /^\/api\/(progress)(?:\/([\w-]+)\/(\d{1,6}|done))?$/.exec(pathname);
      if (asked) return answer(workspace, req.method, asked);
      if (pathname === "/api/push") return notifications(workspace, req, post);
      if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405 });
      try {
        const path = decodeURIComponent(new URL(req.url).pathname);
        const site = realpathSync(join(workspace, "site"));
        const file = resolve(site, `.${path}`);
        if (file !== site && !file.startsWith(site + sep)) return missing();
        const isFolder = statSync(file).isDirectory();
        if (isFolder && !path.endsWith("/")) return new Response(null, { status: 301, headers: { location: `${path.slice(path.lastIndexOf("/") + 1)}/` } });
        const page = isFolder ? join(file, "index.html") : file;
        if (!existsSync(page)) return missing();
        return new Response(Bun.file(page), { headers: { "cache-control": "no-cache", "x-content-type-options": "nosniff" } });
      } catch {
        return missing();
      }
    },
  });
}

export const webUnit = (curio: string, workspace: string, port: number) => `# ${MINE}
[Unit]
Description=Curio's page, on this machine only

[Service]
ExecStart=${unitArg(curio)} serve ${port} --dir ${unitArg(workspace)}
Restart=on-failure

[Install]
WantedBy=default.target
`;

const proxyTo = (port: number) => `http://127.0.0.1:${port}`;

export function tailnetPortOf(status: ServeStatus, local: number): number | null {
  const mine = Object.entries(status.Web ?? {}).find(([, site]) => Object.values(site.Handlers ?? {}).some((h) => h.Proxy === proxyTo(local)));
  return mine ? Number(mine[0].slice(mine[0].lastIndexOf(":") + 1)) : null;
}

export const isPublic = (status: ServeStatus, port: number) => Object.entries(status.AllowFunnel ?? {}).some(([k, open]) => open && k.endsWith(`:${port}`));

/** Never a port that is in use, nor one that Tailscale Funnel opens to the internet. */
export function freeTailnetPort(status: ServeStatus): number {
  const taken = new Set([...Object.keys(status.TCP ?? {}), ...[...Object.keys(status.Web ?? {}), ...Object.keys(status.AllowFunnel ?? {})].map((k) => k.slice(k.lastIndexOf(":") + 1))]);
  let port = TAILNET_PORT;
  while (taken.has(String(port))) port++;
  return port;
}

function freeLocalPort(): number {
  for (let port = LOCAL_PORT; port < LOCAL_PORT + 50; port++) {
    try {
      Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } }).stop(true);
      return port;
    } catch {}
  }
  throw new UserError(`No free port between ${LOCAL_PORT} and ${LOCAL_PORT + 50}`, "Stop something that listens there and try again.");
}

/** Runs one command as root, with sudo asking for the password itself. */
async function asRoot(cmd: string[], say: (text: string) => void) {
  const full = process.getuid?.() === 0 ? cmd : ["sudo", ...cmd];
  say(`  ${full.join(" ")}`);
  const code = await Bun.spawn(full, { env: withoutKeys(), stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited.catch(() => 1);
  if (code !== 0) throw new UserError(`That did not work: ${full.join(" ")}`, "Run it yourself, then do this step again.");
}

const unitFile = () => join(unitDir(), UNIT);
const portInUnit = () => (existsSync(unitFile()) ? Number(/ serve (\d+) /.exec(readFileSync(unitFile(), "utf8"))?.[1]) || null : null);

/** Where `share on` shows this workspace on this machine, or null. */
export const localAddress = (workspace: string) => (existsSync(unitFile()) && readFileSync(unitFile(), "utf8").includes(`--dir ${unitArg(workspace)}\n`) ? `${proxyTo(portInUnit()!)}/` : null);

export async function lingers(): Promise<boolean> {
  return (await run(["loginctl", "show-user", String(userInfo().uid), "--property=Linger", "--value"])).out === "yes";
}

/** What systemd says of the page's own small server, or null when the page is not shared. */
export const pageServer = async () => (existsSync(unitFile()) ? (await run(["systemctl", "--user", "is-active", UNIT])).out || "off" : null);

export async function keepRunning(say: (text: string) => void): Promise<string> {
  if (!(await lingers())) {
    say("\nTo let Curio run while nobody is logged in, this needs your password once:");
    await asRoot(["loginctl", "enable-linger", String(userInfo().uid)], say);
  }
  return "✓ Curio runs without you logged in";
}

async function serveStatus(tailscale: string): Promise<ServeStatus> {
  const { ok, out, err } = await run([tailscale, "serve", "status", "--json"]);
  if (!ok) throw new UserError(`Tailscale did not say what it already shares: ${err.slice(0, 200)}`, "Check it with: tailscale status");
  return JSON.parse(out || "{}") as ServeStatus;
}

export async function shareOn(workspace: string, say: (text: string) => void): Promise<string> {
  if (process.platform !== "linux") throw new UserError("curio share works on Linux only for now", "On a Mac or Windows, see docs/run-daily.md for the tailscale command.");
  const curio = installedCurio();
  const tailscale = Bun.which("tailscale");
  if (!tailscale) throw new UserError("Tailscale is not on this machine, so only this machine can open the page", "Get it at https://tailscale.com/download, then run: curio share on");
  const self = await run([tailscale, "status", "--json"]);
  const name = self.ok ? (JSON.parse(self.out) as { Self?: { DNSName?: string } }).Self?.DNSName?.replace(/\.$/, "") : "";
  if (!name) throw new UserError("Tailscale is here but not signed in", "Run: sudo tailscale up, then: curio share on");

  refuseForeign([unitFile()]);
  const port = portInUnit() ?? freeLocalPort();
  mkdirSync(unitDir(), { recursive: true });
  writeFileSync(unitFile(), webUnit(curio, workspace, port));
  await must(["systemctl", "--user", "daemon-reload"]);
  await must(["systemctl", "--user", "enable", UNIT]);
  await must(["systemctl", "--user", "restart", UNIT]);
  let answers = false;
  for (let i = 0; i < 20 && !answers; i++) {
    await Bun.sleep(250);
    answers = await guardedFetch(`${proxyTo(port)}/`, { allowPrivate: true }).then((r) => r.status === 200, () => false);
  }
  if (!answers) throw new UserError("The page's own small server does not answer", `See why with: journalctl --user -u ${UNIT}`);

  const status = await serveStatus(tailscale);
  let outside = tailnetPortOf(status, port);
  if (!outside) {
    outside = freeTailnetPort(status);
    say("\nTo show the page to your own devices on Tailscale, and to nobody else, this needs your password:");
    await asRoot([tailscale, "serve", "--bg", `--https=${outside}`, proxyTo(port)], say);
    if (tailnetPortOf(await serveStatus(tailscale), port) !== outside) throw new UserError("Tailscale does not share the page yet", "Look at what it said above, then run: curio share on");
  }
  if (isPublic(await serveStatus(tailscale), outside)) throw new UserError(`Tailscale Funnel opens port ${outside} to the whole internet, and with it this page`, `Close it with: sudo tailscale funnel --https=${outside} off, then run: curio share on`);
  return `✓ On your phone, with Tailscale on: https://${name}:${outside}/\nStop it with: curio share off`;
}

export async function shareOff(say: (text: string) => void): Promise<string> {
  const port = portInUnit();
  if (process.platform !== "linux" || !port) return "The page was not shared.";
  refuseForeign([unitFile()]);
  const tailscale = Bun.which("tailscale");
  const outside = tailscale ? tailnetPortOf(await serveStatus(tailscale), port) : null;
  if (tailscale && outside) await asRoot([tailscale, "serve", `--https=${outside}`, "off"], say);
  await run(["systemctl", "--user", "disable", "--now", UNIT]);
  rmSync(unitFile(), { force: true });
  await run(["systemctl", "--user", "daemon-reload"]);
  return "The page is no longer shared. Your pages and files stay.";
}
