import type { Database } from "bun:sqlite";
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign, type ECDH } from "node:crypto";
import { listTitle } from "../look/titles.ts";
import { guardedFetch } from "./net.ts";
import { plain } from "./render/html.ts";
import type { Edition } from "./types.ts";

// Web Push: the browser's own service (Apple, Google, Mozilla) brings a message to a phone that has Curio closed.
// It is sealed for that one browser, so the service learns that something came, never what.

/** What a browser gives when a person allows notifications. The address is a secret: whoever has it, and the key, can send. */
export type Device = { endpoint: string; p256dh: string; auth: string };
export type Message = { title: string; body: string; tag: string };
type Post = typeof guardedFetch;
type Key = { x: string; y: string; d: string };

const bytes = (text: string) => Buffer.from(text, "base64url");
const derive = (key: Buffer, salt: Buffer, info: Buffer | string, length: number) => Buffer.from(hkdfSync("sha256", key, salt, info, length));
const freshKeys = () => {
  const keys = createECDH("prime256v1");
  keys.generateKeys();
  return keys;
};

/** RFC 8291, in one record. The salt and our keys are new for each message; only the test gives its own. */
export function seal(text: string, to: Device, salt: Buffer = randomBytes(16), mine: ECDH = freshKeys()): Buffer {
  const theirs = bytes(to.p256dh);
  const ours = mine.getPublicKey();
  const secret = derive(mine.computeSecret(theirs), bytes(to.auth), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, ours]), 32);
  const cipher = createCipheriv("aes-128-gcm", derive(secret, salt, "Content-Encoding: aes128gcm\0", 16), derive(secret, salt, "Content-Encoding: nonce\0", 12));
  const size = Buffer.from([0, 0, 16, 0, ours.length]); // records of 4096 bytes
  return Buffer.concat([salt, size, ours, cipher.update(`${text}\x02`), cipher.final(), cipher.getAuthTag()]);
}

/** Made once and kept in the database, next to the devices that know it: with another key, all of them would have to ask again. */
function ownKey(db: Database): Key {
  const stored = () => db.query("select key_json from push_key").get() as { key_json: string } | null;
  if (!stored()) db.run("insert into push_key (id, key_json) values (1, ?) on conflict do nothing", [JSON.stringify(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }))]);
  return JSON.parse(stored()!.key_json) as Key;
}
const publicPart = (key: Key) => Buffer.concat([Buffer.from([4]), bytes(key.x), bytes(key.y)]).toString("base64url");
export const publicKey = (db: Database) => publicPart(ownKey(db));

/** RFC 8292: says to the push service that this comes from the Curio the person allowed. */
function pass(key: Key, endpoint: string, now: Date): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: "https://github.com/codest-be/curio" };
  const text = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
  const signature = sign("sha256", Buffer.from(text), { key: createPrivateKey({ key: { kty: "EC", crv: "P-256", ...key }, format: "jwk" }), dsaEncoding: "ieee-p1363" });
  return `vapid t=${text}.${signature.toString("base64url")}, k=${publicPart(key)}`;
}

/** What the push service answers, 0 when it does not. `problem` is for a person, and never has the whole address. */
async function send(key: Key, to: Device, message: Message, now: Date, post: Post): Promise<{ status: number; problem: string }> {
  const body = seal(JSON.stringify(message), to);
  const headers = {
    authorization: pass(key, to.endpoint, now),
    "content-type": "application/octet-stream",
    "content-encoding": "aes128gcm",
    "content-length": String(body.length),
    ttl: "86400", // a phone that was off still gets it today
  };
  const { host } = new URL(to.endpoint);
  try {
    const answer = await post(to.endpoint, { post: body, headers, maxBytes: 10_000, truncate: true });
    const fine = answer.status >= 200 && answer.status < 300;
    return { status: answer.status, problem: fine ? "" : plain(`${host} answered ${answer.status} ${new TextDecoder().decode(answer.body)}`, 200) };
  } catch (e) {
    return { status: 0, problem: `${host}: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Null when it is not what a browser gives. */
export function asDevice(given: unknown): Device | null {
  const { endpoint, keys } = (given ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const { p256dh, auth } = keys ?? {};
  if (typeof endpoint !== "string" || typeof p256dh !== "string" || typeof auth !== "string") return null;
  if (endpoint.length > 2000 || !URL.canParse(endpoint) || new URL(endpoint).protocol !== "https:") return null;
  const point = bytes(p256dh);
  return point.length === 65 && point[0] === 4 && bytes(auth).length === 16 ? { endpoint, p256dh, auth } : null;
}

/** Keeps a device once a first message reached its push service, so "on" always means that it works. Returns the status for the page. */
export async function addDevice(db: Database, device: Device, now: Date, post: Post = guardedFetch): Promise<{ status: number; problem: string }> {
  if (db.query("select 1 from devices where endpoint = ?").get(device.endpoint)) return { status: 204, problem: "" };
  const hello = { title: "Notifications are on", body: "Curio tells you here when a new page is ready.", tag: "curio" };
  const { status, problem } = await send(ownKey(db), device, hello, now, post);
  if (problem) return { status: status >= 400 && status < 500 && status !== 429 ? 410 : 502, problem }; // 410: this device never works, 502: not now
  // Today's page is there already when there is one, so the next message is for the next page.
  db.run("insert into devices (endpoint, p256dh, auth, told) values (?, ?, ?, (select max(date) from editions)) on conflict do nothing", [device.endpoint, device.p256dh, device.auth]);
  return { status: 204, problem: "" };
}

export const removeDevice = (db: Database, endpoint: string) => void db.run("delete from devices where endpoint = ?", [endpoint]);

export const messageOf = ({ date, day, picks }: Edition): Message => ({
  title: plain(day?.headline ?? `${picks.length} new pick${picks.length === 1 ? "" : "s"}`, 120),
  body: plain(day?.throughline ?? picks.slice(0, 3).map((p) => listTitle(p.item.title)).join(" · "), 240),
  tag: date,
});

/** Tells each device once about a day, also when it is picked again. A device that did not get it is tried at the next run. Returns what went wrong. */
export async function tellDevices(db: Database, edition: Edition, now: Date, post: Post = guardedFetch): Promise<string[]> {
  if (!edition.picks.length) return [];
  const devices = db.query("select endpoint, p256dh, auth from devices where told is null or told < ?").all(edition.date) as Device[];
  const message = messageOf(edition);
  const told = await Promise.all(
    devices.map(async (device) => {
      const { status, problem } = await send(ownKey(db), device, message, now, post);
      if (status === 404 || status === 410) return removeDevice(db, device.endpoint), ""; // the person took Curio off that phone, or its permission
      if (!problem) db.run("update devices set told = ? where endpoint = ?", [edition.date, device.endpoint]);
      return problem;
    }),
  );
  return told.filter(Boolean);
}
