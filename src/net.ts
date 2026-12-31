import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { UserError } from "./types.ts";
import pkg from "../package.json";

export const USER_AGENT = `Curio/${pkg.version} (+https://github.com/codest-be/curio)`;
const MAX_HOPS = 5;

export type NetOptions = {
  headers?: Record<string, string>;
  maxBytes?: number;
  timeoutMs?: number;
  allowPrivate?: boolean;
  /** Keep the first maxBytes instead of failing when the body is longer. */
  truncate?: boolean;
  /** Send this body with POST. A redirect is then an answer, not followed. */
  post?: string | Uint8Array;
};
export type NetResponse = { status: number; url: string; headers: Headers; body: Uint8Array };

export class NetError extends Error {
  constructor(message: string, readonly kind: "blocked" | "network" | "too big" | "timeout" | "redirects") {
    super(message);
  }
}

function v4Bytes(host: string): number[] | null {
  const p = host.split(".");
  if (p.length !== 4 || p.some((x) => !/^\d{1,3}$/.test(x) || Number(x) > 255)) return null;
  return p.map(Number);
}

function v6Bytes(host: string): number[] | null {
  let h = host.replace(/%.*$/, "");
  const tail = h.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const b = v4Bytes(tail[1]!);
    if (!b) return null;
    h = h.slice(0, -tail[1]!.length) + ((b[0]! << 8) | b[1]!).toString(16) + ":" + ((b[2]! << 8) | b[3]!).toString(16);
  }
  const halves = h.split("::");
  if (halves.length > 2) return null;
  const groups = (s: string) => (s ? s.split(":") : []);
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  const fill = 8 - head.length - rest.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const all = [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...rest];
  const out: number[] = [];
  for (const g of all) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    const n = parseInt(g, 16);
    out.push(n >> 8, n & 255);
  }
  return out;
}

function privateV4(o: number[]): boolean {
  const [a = 0, b = 0, c = 0] = o;
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

/** True for any address a feed has no business reaching. Unparseable counts as private. */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return privateV4(v4Bytes(ip)!);
  const b = kind === 6 ? v6Bytes(ip) : null;
  if (!b) return true;
  const zeros = (n: number) => b.slice(0, n).every((x) => x === 0);
  if (zeros(10) && b[10] === 255 && b[11] === 255) return privateV4(b.slice(12)); // ::ffff:a.b.c.d
  if (zeros(12)) return true; // ::, ::1 and the deprecated ::a.b.c.d
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b.slice(4, 12).every((x) => x === 0)) return privateV4(b.slice(12)); // NAT64
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return true; // NAT64 for local use
  if (zeros(8) && b[8] === 255 && b[9] === 255) return true; // ::ffff:0:a.b.c.d
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return true; // Teredo
  if (b[0] === 0x20 && b[1] === 0x02) return privateV4(b.slice(2, 6)); // 6to4
  return (b[0]! & 0xfe) === 0xfc || (b[0] === 0xfe && (b[1]! & 0xc0) >= 0x80) || b[0] === 0xff; // fc00::/7, fe80::/10 and fec0::/10, multicast
}

const PRIVATE_NAME = /(^|\.)(localhost|local|internal|lan|home\.arpa|ts\.net)$/;

/** Sync check on the name or literal only; no DNS. */
export function blockedHost(hostname: string): string | null {
  const h = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (isIP(h)) return isPrivateAddress(h) ? `${h} is a private or local address` : null;
  return PRIVATE_NAME.test(h) ? `${h} is a local or tailnet name` : null;
}

type Addr = { address: string; family: number };

async function resolveChecked(hostname: string, allowPrivate: boolean): Promise<Addr[]> {
  const h = hostname.replace(/^\[|\]$/g, "");
  if (isIP(h)) {
    if (!allowPrivate && isPrivateAddress(h)) throw new NetError(`${h} is a private or local address`, "blocked");
    return [{ address: h, family: isIP(h) }];
  }
  if (!allowPrivate) {
    const why = blockedHost(h);
    if (why) throw new NetError(why, "blocked");
  }
  let addrs: Addr[];
  try {
    addrs = await lookup(h, { all: true });
  } catch (e) {
    throw new NetError(`cannot resolve ${h}: ${(e as { code?: string }).code ?? e}`, "network");
  }
  if (!addrs.length) throw new NetError(`cannot resolve ${h}`, "network");
  if (!allowPrivate) {
    const bad = addrs.find((a) => isPrivateAddress(a.address));
    if (bad) throw new NetError(`${h} resolves to ${bad.address}, a private or local address`, "blocked");
  }
  return addrs.sort((a, b) => a.family - b.family); // IPv4 first: not every machine can reach IPv6
}

const hostLocks = new Map<string, Promise<unknown>>();
function withHost<T>(host: string, fn: () => Promise<T>): Promise<T> {
  const run = (hostLocks.get(host) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  hostLocks.set(host, tail);
  void tail.then(() => hostLocks.get(host) === tail && hostLocks.delete(host));
  return run;
}

function oneHop(url: URL, ip: Addr, opts: NetOptions, signal: AbortSignal): Promise<NetResponse & { location: string | null }> {
  const max = opts.maxBytes ?? 25 * 1024 * 1024;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const mod: typeof http = url.protocol === "https:" ? (https as unknown as typeof http) : http;
  return new Promise((resolve, reject) => {
    const fail = (e: unknown) => reject(e instanceof NetError ? e : new NetError(`${(e as Error).message}`, "network"));
    const req = mod.request(
      {
        // The address that was checked is the one connected to; the certificate is still checked against the name.
        protocol: url.protocol, hostname: ip.address, servername: isIP(host) ? undefined : host, port, path: url.pathname + url.search, method: opts.post === undefined ? "GET" : "POST",
        headers: { host: url.host, "user-agent": USER_AGENT, accept: "application/atom+xml, application/rss+xml, application/xml;q=0.9, text/html;q=0.8, */*;q=0.5", "accept-encoding": "gzip, deflate, br", ...opts.headers },
      } as http.RequestOptions,
      (res) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) for (const x of Array.isArray(v) ? v : [v]) if (x !== undefined) headers.append(k, x);
        const status = res.statusCode ?? 0;
        const location = status >= 300 && status < 400 ? headers.get("location") : null;
        const declared = Number(headers.get("content-length"));
        if (!opts.truncate && declared > max) return res.destroy(), fail(new NetError(`body is ${declared} bytes, over the ${max} byte limit`, "too big"));
        const enc = (headers.get("content-encoding") ?? "").toLowerCase().trim();
        const dec = status === 304 || status === 204 ? null : enc === "gzip" || enc === "x-gzip" ? createGunzip() : enc === "deflate" ? createInflate() : enc === "br" ? createBrotliDecompress() : null;
        const out = dec ? res.pipe(dec) : res;
        const chunks: Buffer[] = [];
        let size = 0;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          res.destroy();
          resolve({ status, url: url.href, headers, body: new Uint8Array(Buffer.concat(chunks)), location });
        };
        out.on("data", (c: Buffer) => {
          if (done) return;
          size += c.length;
          if (size > max) {
            if (!opts.truncate) return (done = true), res.destroy(), reject(new NetError(`body is over the ${max} byte limit`, "too big"));
            chunks.push(c.subarray(0, c.length - (size - max)));
            return finish();
          }
          chunks.push(c);
        });
        out.on("end", finish);
        out.on("error", (e) => !done && ((done = true), fail(e)));
        res.on("error", (e) => !done && ((done = true), fail(e)));
      },
    );
    req.on("error", fail);
    const timeout = () => (reject(new NetError("timed out", "timeout")), req.destroy()); // reject first: destroy ends the body as if it were complete
    if (signal.aborted) timeout();
    else signal.addEventListener("abort", timeout, { once: true });
    req.end(opts.post);
  });
}

/** Every network call in Curio goes through here. */
export async function guardedFetch(url: string, opts: NetOptions = {}): Promise<NetResponse> {
  const timer = new AbortController();
  const clock = setTimeout(() => timer.abort(), opts.timeoutMs ?? 20_000);
  try {
    return await follow(url, opts, timer.signal);
  } finally {
    clearTimeout(clock);
  }
}

async function follow(url: string, opts: NetOptions, signal: AbortSignal): Promise<NetResponse> {
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    throw new UserError(`"${url}" is not a URL`, "Use a full address such as https://example.com/feed.xml");
  }
  const origin = current.host;
  let headers = opts.headers;
  for (let hop = 0; ; hop++) {
    if (current.protocol !== "http:" && current.protocol !== "https:") throw new NetError(`${current.protocol} is not http or https`, "blocked");
    if (current.username || current.password) throw new NetError("addresses with a user name or password are not fetched", "blocked");
    // a person's "allow host:" opens that host and port only, not wherever it redirects to
    const allow = !!opts.allowPrivate && current.host === origin;
    const port = current.port || (current.protocol === "https:" ? "443" : "80");
    if (!allow && port !== "80" && port !== "443") throw new NetError(`port ${port} is not allowed on a public address; if this feed is on your own machine or network, add "allow host: ${current.hostname}" to sources.txt`, "blocked");
    const res = await withHost(current.host, async () => {
      const addrs = await resolveChecked(current.hostname, allow);
      for (const [i, ip] of addrs.entries()) {
        try {
          return await oneHop(current, ip, { ...opts, headers }, signal); // only addresses that passed the check are tried
        } catch (e) {
          if (i === addrs.length - 1 || !(e instanceof NetError) || e.kind !== "network") throw e;
        }
      }
      throw new NetError("no address", "network");
    });
    if (res.location === null || opts.post !== undefined) return res;
    if (hop >= MAX_HOPS) throw new NetError(`more than ${MAX_HOPS} redirects`, "redirects");
    let next: URL;
    try {
      next = new URL(res.location, current);
    } catch {
      throw new NetError(`redirect to "${res.location}" is not a URL`, "network");
    }
    if (current.protocol === "https:" && next.protocol === "http:") throw new NetError(`redirect from https to ${next.href} refused`, "blocked");
    if (next.host !== current.host && headers) {
      headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !/^(cookie|authorization)$/i.test(k)));
    }
    current = next;
  }
}
