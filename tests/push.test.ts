import { afterAll, expect, test } from "bun:test";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { openDb } from "../src/db";
import type { NetOptions } from "../src/net";
import { addDevice, messageOf, publicKey, seal, tellDevices, type Device } from "../src/push";
import { notify, worker } from "../src/render/assets";
import { renderPages } from "../src/render/pages";
import { servePages } from "../src/share";
import { exampleDay, exampleEdition } from "./render-example";

const b64 = (b: Buffer | string) => Buffer.from(b as string).toString("base64url");
const un = (s: string) => Buffer.from(s, "base64url");
const derive = (key: Buffer, salt: Buffer, info: string | Buffer, n: number) => Buffer.from(hkdfSync("sha256", key, salt, info, n));

/** A phone: it gives out an address and keys, and reads what is sealed for it. */
function phone(endpoint: string) {
  const keys = createECDH("prime256v1");
  keys.generateKeys();
  const auth = randomBytes(16);
  const device: Device = { endpoint, p256dh: b64(keys.getPublicKey()), auth: b64(auth) };
  const read = (sealed: Buffer) => {
    const [salt, theirs, rest] = [sealed.subarray(0, 16), sealed.subarray(21, 86), sealed.subarray(86)];
    const secret = derive(keys.computeSecret(theirs), auth, Buffer.concat([Buffer.from("WebPush: info\0"), keys.getPublicKey(), theirs]), 32);
    const open = createDecipheriv("aes-128-gcm", derive(secret, salt, "Content-Encoding: aes128gcm\0", 16), derive(secret, salt, "Content-Encoding: nonce\0", 12));
    open.setAuthTag(rest.subarray(-16));
    const text = Buffer.concat([open.update(rest.subarray(0, -16)), open.final()]);
    expect(text.at(-1)).toBe(2);
    return JSON.parse(text.subarray(0, -1).toString());
  };
  return { device, read, given: { endpoint, expirationTime: null, keys: { p256dh: device.p256dh, auth: device.auth } } };
}

/** The push services of the world. */
function service() {
  const sent: { url: string; opts: NetOptions }[] = [];
  const says = new Map<string, number | Error>();
  const post = async (url: string, opts: NetOptions = {}) => {
    sent.push({ url, opts });
    const status = says.get(url) ?? 201;
    if (status instanceof Error) throw status;
    return { status, url, headers: new Headers(), body: new TextEncoder().encode(status < 300 ? "" : '{"reason":"BadWebPushTopic"}') };
  };
  return { sent, says, post };
}

const fresh = () => mkdtempSync(join(tmpdir(), "curio-push-"));
const APPLE = "https://web.push.apple.com/phone";
const GOOGLE = "https://fcm.googleapis.com/fcm/send/laptop";
const now = new Date("2026-12-30T05:31:00Z");

test("a message is sealed exactly like the example in RFC 8291", () => {
  const mine = createECDH("prime256v1");
  mine.setPrivateKey(un("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"));
  const to = { endpoint: "", p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };
  expect(b64(seal("When I grow up, I want to be a watermelon", to, un("DGv6ra1nlYgDCS1FRnbzlw"), mine))).toBe(
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  );
});

test("a device hears of a day once, also after another run or a fresh pick, and of the next day again", async () => {
  const db = openDb(fresh());
  const { device, read } = phone(APPLE);
  const { sent, post } = service();
  expect((await addDevice(db, device, now, post)).status).toBe(204);
  expect(read(sent[0]!.opts.post as Buffer).title).toBe("Notifications are on");
  expect((await addDevice(db, device, now, post)).status).toBe(204); // the page asks on every visit
  expect(sent).toHaveLength(1);

  for (const _ of [1, 2]) expect(await tellDevices(db, exampleDay("2026-12-30"), now, post)).toEqual([]);
  expect(sent).toHaveLength(2);
  expect(read(sent[1]!.opts.post as Buffer)).toEqual({ title: "Old things that refuse to be switched off", body: expect.stringMatching(/^A ferry two towns .{100,230}…$/), tag: "2026-12-30" });
  await tellDevices(db, exampleEdition("2026-12-31"), now, post);
  expect(sent).toHaveLength(3);
  await tellDevices(db, exampleEdition("2027-01-01", 0), now, post); // a quiet day is no news
  expect(sent).toHaveLength(3);
});

test("the push service gets a pass signed with Curio's own key, and nothing it can read", async () => {
  const db = openDb(fresh());
  const { sent, post } = service();
  await addDevice(db, phone(APPLE).device, now, post);
  const { headers, post: body } = sent[0]!.opts;
  const [, head, claims, signature, key] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(headers!.authorization!)!;
  expect(key).toBe(publicKey(db));
  const point = un(key!);
  const pub = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64(point.subarray(1, 33)), y: b64(point.subarray(33)) }, format: "jwk" });
  expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: pub, dsaEncoding: "ieee-p1363" }, un(signature!))).toBe(true);
  expect(JSON.parse(un(claims!).toString())).toEqual({ aud: "https://web.push.apple.com", exp: now.getTime() / 1000 + 43_200, sub: "https://github.com/codest-be/curio" });
  expect(Object.keys(headers!).sort()).toEqual(["authorization", "content-encoding", "content-length", "content-type", "ttl"]);
  expect(headers!["content-length"]).toBe(String((body as Buffer).length));
  expect((body as Buffer).toString("latin1")).not.toContain("Notifications");
});

test("a device that is gone is forgotten, one that did not answer is tried again, and neither stops the other", async () => {
  const db = openDb(fresh());
  const { sent, says, post } = service();
  for (const at of [APPLE, GOOGLE, "https://push.example/3"]) await addDevice(db, phone(at).device, now, post);
  says.set(APPLE, 410).set(GOOGLE, new Error("timed out")).set("https://push.example/3", 201);
  sent.length = 0;
  expect(await tellDevices(db, exampleDay(), now, post)).toEqual(["fcm.googleapis.com: timed out"]); // the whole address is a secret
  expect(sent).toHaveLength(3);
  says.clear();
  sent.length = 0;
  expect(await tellDevices(db, exampleDay(), now, post)).toEqual([]);
  expect(sent.map((s) => s.url)).toEqual([GOOGLE]);
});

test("a day without an opening says how many picks there are, and a long title is cut", () => {
  expect(messageOf(exampleEdition("2026-12-30", 1))).toMatchObject({ title: "1 new pick", body: expect.stringMatching(/^The ferry that nobody/) });
  const edition = exampleEdition("2026-12-30", 3);
  for (const p of edition.picks) p.item.title = "é".repeat(5000);
  expect(Buffer.byteLength(JSON.stringify(messageOf(edition)))).toBeLessThan(3000); // a push service takes 4096 bytes
});

const served = service();
const dir = fresh();
const server = servePages(dir, 0, served.post);
afterAll(() => void server.stop(true));
const api = (method = "GET", body?: unknown, headers = {}) => fetch(new URL("/api/push", server.url), { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
const known = () => {
  const db = openDb(dir);
  const all = (db.query("select endpoint from devices").all() as { endpoint: string }[]).map((d) => d.endpoint);
  db.close();
  return all;
};

test("the server keeps a device that a first message reached, and no other", async () => {
  const { key } = (await (await api()).json()) as { key: string };
  expect([un(key).length, ((await (await api()).json()) as { key: string }).key]).toEqual([65, key]);
  for (const [status, answer] of [[403, 410], [500, 502], [429, 502], [new Error("offline"), 502]] as const) {
    served.says.set(APPLE, status);
    const refused = await api("PUT", phone(APPLE).given);
    expect([refused.status, await refused.text()]).toEqual([answer, typeof status === "number" ? `web.push.apple.com answered ${status} {"reason":"BadWebPushTopic"}` : "web.push.apple.com: offline"]); // the page shows it
  }
  expect(known()).toEqual([]);
  served.says.clear();
  const { given } = phone(APPLE);
  expect((await api("PUT", given)).status).toBe(204);
  expect(known()).toEqual([APPLE]);
  expect((await api("DELETE", given)).status).toBe(204);
  expect(known()).toEqual([]);
});

test("what is no device, and what comes from another website, is refused", async () => {
  const { given } = phone(APPLE);
  served.sent.length = 0;
  for (const bad of ["", "no", "null", "[]", {}, { ...given, endpoint: "http://web.push.apple.com/x" }, { ...given, endpoint: 1 }, { ...given, keys: null }, { ...given, keys: { p256dh: "AAAA", auth: given.keys.auth } }, { ...given, keys: { ...given.keys, auth: "AAAA" } }])
    expect((await api("PUT", bad)).status).toBe(400);
  expect((await api("PUT", { ...given, more: "x".repeat(20_000) })).status).toBe(413);
  expect((await api("POST", given)).status).toBe(405);
  const asked = await api("OPTIONS", undefined, { origin: "https://evil.example", "access-control-request-method": "PUT" });
  expect([asked.status, asked.headers.get("access-control-allow-origin")]).toEqual([405, null]);
  expect((await api("GET", undefined, { host: "rebind.evil.example" })).status).toBe(421);
  expect(served.sent).toEqual([]);
});

/** One browser with today's page. `permission` is what the person answers; `over` changes what the browser is. */
async function browser(answer: (method: string, body: any) => Promise<Response> | Response, over: { permission?: string; known?: boolean; iPhoneTab?: boolean; page?: string } = {}) {
  const { document, Event } = parseHTML(renderPages([exampleDay()])[over.page ?? "index.html"]!);
  const asked: string[] = [];
  let here = over.known ?? false;
  const subscription = { unsubscribe: async () => ((here = false), true), toJSON: () => phone(APPLE).given };
  const pushManager = { getSubscription: async () => (here ? subscription : null), subscribe: async (o: { applicationServerKey: string }) => ((here = true), asked.push(`key ${o.applicationServerKey}`), subscription) };
  const registration = { pushManager };
  const serviceWorker = { getRegistration: async () => (over.known ? registration : undefined), register: async (url: string) => void asked.push(url), ready: Promise.resolve(registration) };
  const Notification = { permission: over.known ? "granted" : "default", requestPermission: async () => (Notification.permission = over.permission ?? "granted") };
  const navigator = over.iPhoneTab ? { standalone: false, serviceWorker } : { serviceWorker };
  const window = over.iPhoneTab ? {} : { PushManager: {}, Notification };
  const fetcher = async (url: string, init: RequestInit) => {
    expect(url).toBe("https://curio.test:8444/api/push");
    asked.push(init.method!);
    return answer(init.method!, init.body && JSON.parse(init.body as string));
  };
  new Function("document", "location", "navigator", "window", "Notification", "fetch", notify)(document, new URL("https://curio.test:8444/index.html"), navigator, window, Notification, fetcher);
  await Bun.sleep(20);
  const $ = (id: string) => document.getElementById(id) as any;
  return {
    asked, subscribed: () => here,
    shown: () => !!$("notify") && !$("notify").hidden,
    button: () => ($("notify-toggle").hidden ? null : $("notify-toggle").textContent),
    says: () => $("notify-says").textContent as string,
    tap: async () => { $("notify-toggle").dispatchEvent(new Event("click", { bubbles: true })); await Bun.sleep(20); },
  };
}
const curio = (method: string) => (method === "GET" ? Response.json({ key: "KEY" }) : new Response(null, { status: 204 }));

test("one tap turns notifications on, another turns them off", async () => {
  const b = await browser(curio);
  expect([b.shown(), b.button(), b.says()]).toEqual([true, "Notify me when a new page is ready", ""]);
  await b.tap();
  expect(b.asked).toEqual(["GET", "https://curio.test:8444/sw.js", "key KEY", "PUT"]);
  expect([b.button(), b.says()]).toEqual(["Stop notifications", "This device gets a notification when a new page is ready."]);
  await b.tap();
  expect([b.subscribed(), b.asked.at(-1), b.button()]).toEqual([false, "DELETE", "Notify me when a new page is ready"]);
});

test("the button never says on when no message can come", async () => {
  const refused = (method: string) => (method === "GET" ? curio(method) : new Response("web.push.apple.com answered 400", { status: 410 }));
  const b = await browser(refused);
  await b.tap();
  expect([b.subscribed(), b.button(), b.says()]).toEqual([false, "Notify me when a new page is ready", expect.stringMatching(/did not work.*answered 400$/)]);
  const lost = await browser(refused, { known: true }); // Curio lost its database, so it does not know this phone
  expect([lost.subscribed(), lost.button()]).toEqual([false, "Notify me when a new page is ready"]);
  const hiccup = await browser((method) => (method === "GET" ? curio(method) : new Response(null, { status: 500 })), { known: true });
  expect(hiccup.subscribed()).toBe(true); // Curio still knows this phone, so it must go on listening
  const back = await browser(curio, { known: true });
  expect([back.asked, back.button()]).toEqual([["GET", "PUT"], "Stop notifications"]);
});

test("it shows only where it can work, and says what an iPhone needs", async () => {
  expect((await browser(() => new Response(null, { status: 404 }))).shown()).toBe(false);
  expect((await browser(() => Promise.reject(new Error("offline")))).shown()).toBe(false);
  expect((await browser(curio, { page: "2026-12-30/index.html" })).shown()).toBe(false);
  const tab = await browser(curio, { iPhoneTab: true });
  expect([tab.shown(), tab.button(), tab.says()]).toEqual([true, null, expect.stringContaining("home screen")]);
  const no = await browser(curio, { permission: "denied" });
  await no.tap();
  expect([no.asked, no.button(), no.says()]).toEqual([["GET"], null, expect.stringContaining("blocked")]);
});

test("the phone shows what came, and a tap opens today in the page that is open, or else a new one", async () => {
  const on: Record<string, (e: any) => void> = {};
  const did: unknown[] = [];
  let pages: object[] = [];
  const self = {
    addEventListener: (type: string, f: (e: any) => void) => (on[type] = f),
    registration: { scope: "https://curio.test:8444/", showNotification: async (title: string, o: object) => void did.push([title, o]) },
    clients: { matchAll: async () => pages, openWindow: async (url: string) => void did.push(url) },
  };
  new Function("self", worker)(self);
  const fire = async (type: string, e: object) => { let work; on[type]!({ ...e, waitUntil: (p: Promise<unknown>) => (work = p) }); await work; };
  await fire("push", { data: { json: () => ({ title: "A day", body: "Three pieces.", tag: "2026-12-30" }) } });
  expect(did.splice(0)).toEqual([["A day", { body: "Three pieces.", tag: "2026-12-30", icon: "assets/apple-touch-icon.png" }]]);
  const tap = () => fire("notificationclick", { notification: { close: () => did.push("closed") } });
  await tap();
  expect(did.splice(0)).toEqual(["closed", "https://curio.test:8444/index.html"]);
  pages = [{ url: "https://curio.test:8444/saved/index.html", focus: async () => did.push("in front"), postMessage: (m: string) => did.push(m) }];
  await tap();
  expect(did).toEqual(["closed", "today", "in front"]);
});
