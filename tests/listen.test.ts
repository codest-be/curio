import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { describeListener, listen, listenerFrom, toHear, type Listener } from "../src/listen.ts";
import { guardedFetch } from "../src/net.ts";
import { parseSettings } from "../src/settings.ts";
import type { Item } from "../src/types.ts";

const get = async (url: string) => ({ status: url.endsWith("gone.mp3") ? 404 : 200, url, headers: new Headers(), body: new TextEncoder().encode("RECORDING") });

const episode = (over: Partial<Item> = {}): Item => ({
  id: "e", url: "https://p.example/1", sourceUrl: "https://p.example/feed", sourceName: "P", title: "One", teaser: "", text: "", kind: "episode",
  minutes: 1, publishedAt: null, firstSeenAt: "2026-12-30T05:00:00Z", audioUrl: "https://p.example/1.mp3", ...over,
});
const dir = mkdtempSync(join(tmpdir(), "curio-listen-test-"));
const program = (name: string, body: string) => {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return { program: file };
};

test("only episodes with a recording, no transcript yet and a sane length are heard", () => {
  const list = [episode(), episode({ id: "read", transcript: "x", transcriptUrl: "https://p.example/1.vtt" }), episode({ id: "video", kind: "video" }), episode({ id: "silent", audioUrl: null }), episode({ id: "endless", minutes: 600 })];
  expect(toHear(list).now.map((i) => i.id)).toEqual(["e"]);
  expect(toHear(list).tooMuch.map((i) => i.id)).toEqual(["endless"]);
});

test("the shortest episodes first, three hours a day, and never again one that gave nothing", () => {
  const list = [episode({ id: "long", minutes: 100 }), episode({ id: "mid", minutes: 90 }), episode({ id: "short", minutes: 20 })];
  expect(toHear(list).now.map((i) => i.id)).toEqual(["short", "mid"]);
  expect(toHear(list).tooMuch.map((i) => i.id)).toEqual(["long"]);
  const later = [episode({ id: "heard", minutes: 60, transcript: "x" }), episode({ id: "nothing", minutes: 90, unheard: "it repeats" }), ...list];
  expect(toHear(later).now.map((i) => i.id)).toEqual(["short"]);
});

test("the program gets the recording and what it prints is kept", async () => {
  const db = openDb(dir);
  db.run("insert into items (id, url, source_url, source_name, title, teaser, text, kind, first_seen_at) values ('e','u','s','P','One','','','episode','2026-12-30')");
  const item = episode();
  expect(await listen(db, [item], program("ok", `cat "$1"; echo; for i in $(seq 90); do echo "[00:00:0$((i % 10)).000 --> 00:00:09.000]   word$i"; done`), undefined, get)).toEqual([]);
  expect(item.transcript).toStartWith("RECORDING word1 word2");
  expect((db.query("select transcript from items where id = 'e'").get() as { transcript: string }).transcript).toBe(item.transcript!);
});

test("a missing recording, a failing program and near silence are reported and stop nothing", async () => {
  const db = openDb(dir);
  const items = [episode({ title: "gone", audioUrl: "https://p.example/gone.mp3" }), episode({ title: "fails" })];
  const failed = await listen(db, items, program("bad", "echo no model >&2; exit 3"), undefined, get);
  expect(failed.map((f) => f.title)).toEqual(["gone", "fails"]);
  expect(failed[1]!.reason).toContain("exited with code 3: no model");
  const began = Date.now();
  expect((await listen(db, [episode()], program("hangs", "sleep 30"), () => 200, get))[0]!.reason).toContain("took too long");
  expect(Date.now() - began).toBeLessThan(5000);
  expect((await listen(db, [episode()], program("silent", "echo hm"), undefined, get))[0]!.reason).toBe("almost nothing was heard");
});

test("the address, model, key and headers from the settings reach the service in OpenAI's format", async () => {
  const seen: Record<string, unknown> = {};
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(req) {
      const form = await req.formData();
      const file = form.get("file") as File;
      Object.assign(seen, { path: new URL(req.url).pathname + new URL(req.url).search, auth: req.headers.get("authorization"), extra: req.headers.get("x-team"), model: form.get("model"), name: file.name, text: await file.text() });
      return Response.json({ text: "said ".repeat(90) });
    },
  });
  try {
    const listener = listenerFrom(parseSettings(`# audio\nCURIO_TRANSCRIBE=http://127.0.0.1:${server.port}/v1/\nCURIO_TRANSCRIBE_MODEL="whisper-x"\nCURIO_TRANSCRIBE_KEY=k-123\nCURIO_TRANSCRIBE_HEADERS=X-Team: blue; api-key: a:b`))!;
    const item = episode();
    const real: typeof guardedFetch = (url, opts) => (url.startsWith("https://p.example") ? get(url) : guardedFetch(url, opts));
    expect(await listen(openDb(dir), [item], listener, undefined, real)).toEqual([]);
    expect(seen).toEqual({ path: "/v1/audio/transcriptions", auth: "Bearer k-123", extra: "blue", model: "whisper-x", name: "recording.mp3", text: "RECORDING" });
    expect(item.transcript).toStartWith("said said");
    expect(describeListener(listener)).toBe(`127.0.0.1:${server.port}, model whisper-x, with a key`);
  } finally {
    server.stop(true);
  }
});

test("a full address with a query stays as it is, and its secrets are not described", () => {
  const l = listenerFrom({ CURIO_TRANSCRIBE: "https://x.openai.azure.com/openai/deployments/w/audio/transcriptions?api-version=1&sig=secret", CURIO_TRANSCRIBE_HEADERS: "api-key: secret" })!;
  expect(l).toMatchObject({ service: "https://x.openai.azure.com/openai/deployments/w/audio/transcriptions?api-version=1&sig=secret", headers: { "api-key": "secret" } });
  expect(describeListener(l)).not.toContain("secret");
  expect(listenerFrom({})).toBeNull();
  expect(() => listenerFrom({ CURIO_TRANSCRIBE: "https://" })).toThrow("not a web address");
});

test("what a service refuses is said plainly, without repeating the key", async () => {
  const service = (status: number, body: string): [Listener, typeof guardedFetch] => [
    { service: "https://s.example/v1/audio/transcriptions", key: "k-123", headers: {} },
    async (url) => (url.startsWith("https://p.example") ? get(url) : { status, url, headers: new Headers(), body: new TextEncoder().encode(body) }),
  ];
  const reason = async (status: number, body: string) => {
    const [l, g] = service(status, body);
    return (await listen(openDb(dir), [episode()], l, undefined, g))[0]!.reason;
  };
  expect(await reason(401, "Incorrect API key provided: k-123")).toMatch(/refused the key.*CURIO_TRANSCRIBE_KEY/);
  expect(await reason(401, "Incorrect API key provided: k-123")).not.toContain("k-123");
  expect(await reason(413, "")).toContain("too big");
  expect(await reason(500, "busy")).toContain("HTTP 500: busy");
  expect(await reason(200, "<html>")).toContain("OpenAI-style");
});

test("far too few words for the length is not taken for the episode", async () => {
  const get9 = { ...episode(), minutes: 9 };
  const few: typeof guardedFetch = async (url) => (url.startsWith("https://p.example") ? get(url) : { status: 200, url, headers: new Headers(), body: new TextEncoder().encode(JSON.stringify({ text: "word ".repeat(700) })) });
  expect((await listen(openDb(dir), [get9], { service: "https://s.example/v1/audio/transcriptions", headers: {} }, undefined, few))[0]!.reason).toContain("only 700 words came back for 9 minutes");
  expect(get9.transcript).toBeFalsy();
});

test("a recording that gives nothing usable is remembered; a service that is down is asked again", async () => {
  const db = openDb(dir);
  db.run("insert or replace into items (id, url, source_url, source_name, title, teaser, text, kind, first_seen_at) values ('e','u','s','P','One','','','episode','2026-12-30')");
  const unheard = () => (db.query("select unheard from items where id = 'e'").get() as { unheard: string | null }).unheard;
  await listen(db, [episode()], program("down", "exit 1"), undefined, get);
  expect(unheard()).toBeNull();
  await listen(db, [episode({ minutes: null })], program("stuck", 'for i in $(seq 900); do echo "Thank you for watching."; done'), undefined, get);
  expect(unheard()).toBe("it repeats the same words over and over");
});
