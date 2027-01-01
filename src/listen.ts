import type { Database } from "bun:sqlite";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { guardedFetch } from "./net.ts";
import { withoutKeys } from "./programs.ts";
import { settingsFile } from "./settings.ts";
import { whatIsWrong } from "./transcript.ts";
import { UserError, type Item } from "./types.ts";

const MAX_BYTES = 400 * 1024 * 1024;
const MAX_MINUTES = 180; // of one episode, and of a whole day: listening takes longer than the sound itself on a small machine
const MAX_UPLOAD = 24 * 1024 * 1024; // OpenAI and others take 25 MB
const WHISPER_TIMES = /^\s*\[(\d+:)?\d\d:\d\d[.,]\d+ --> (\d+:)?\d\d:\d\d[.,]\d+\]/gm;
const SOUND = [".mp3", ".m4a", ".mp4", ".wav", ".ogg", ".flac", ".webm"];

/** Trying again would take as long and give the same. */
class Useless extends Error {}

/** Who writes down what is said: a program on this machine, or a service that speaks OpenAI's format. */
export type Listener = { program: string } | { service: string; model?: string; key?: string; headers: Record<string, string> };

export function listenerFrom(env: Record<string, string | undefined>): Listener | null {
  const where = env.CURIO_TRANSCRIBE?.trim();
  if (!where) return null;
  if (!/^https?:\/\//i.test(where)) return { program: where };
  if (!URL.canParse(where)) throw new UserError(`CURIO_TRANSCRIBE is not a web address: ${where}`, `Fix it in ${settingsFile()}. Example: https://api.groq.com/openai/v1`);
  const url = new URL(where);
  if (!/\/audio\/transcriptions\/?$/.test(url.pathname)) url.pathname = `${url.pathname.replace(/\/$/, "")}/audio/transcriptions`;
  const headers: Record<string, string> = {};
  for (const part of (env.CURIO_TRANSCRIBE_HEADERS ?? "").split(";")) {
    const colon = part.indexOf(":");
    if (colon > 0) headers[part.slice(0, colon).trim().toLowerCase()] = part.slice(colon + 1).trim();
  }
  return { service: url.href, model: env.CURIO_TRANSCRIBE_MODEL || undefined, key: env.CURIO_TRANSCRIBE_KEY || undefined, headers };
}

/** For doctor: never the key, the headers or the query, which may hold one. */
export function describeListener(l: Listener): string {
  if ("program" in l) return `the program ${l.program}`;
  return `${new URL(l.service).host}, ${l.model ? `model ${l.model}` : "no model set"}, ${l.key ? "with a key" : "no key"}`;
}

/** Twice the length of the episode and a bit; a feed that gives no length gets the most. */
const patienceMs = (item: Item) => (2 * (item.minutes ?? MAX_MINUTES) + 10) * 60_000;

const lengthOf = (i: Item) => i.minutes ?? 60;

/** The shortest episodes of the day's picks first, as long as they fit in what earlier runs left of the day's limit. */
export function toHear(picks: Item[]): { now: Item[]; tooMuch: Item[] } {
  const sound = picks.filter((i) => i.kind === "episode" && i.audioUrl);
  let left = MAX_MINUTES - sound.filter((i) => i.unheard || (i.transcript && !i.transcriptUrl)).reduce((sum, i) => sum + lengthOf(i), 0);
  const now: Item[] = [];
  const tooMuch: Item[] = [];
  for (const item of sound.filter((i) => !i.transcript && !i.unheard).sort((a, b) => lengthOf(a) - lengthOf(b))) {
    const fits = lengthOf(item) <= left;
    (fits ? now : tooMuch).push(item);
    if (fits) left -= lengthOf(item);
  }
  return { now, tooMuch };
}

async function runProgram(cmd: string[], patience: number, env = process.env): Promise<string> {
  const proc = Bun.spawn(cmd, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
  let timer: Timer | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => (proc.kill(), reject(new Useless(`${cmd[0]} took too long and was stopped`))), patience);
  });
  const done = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  const [text, trouble, code] = await Promise.race([done, late]).finally(() => clearTimeout(timer));
  if (code !== 0) throw new Error(`${cmd[0]} exited with code ${code}: ${trouble.trim().slice(-200)}`);
  return text;
}

/** Speech at 16 kHz and 16 to 32 kbit/s: three hours stay under the limit. Only sound formats are opened, never a playlist that names other files. */
async function shrink(file: string, minutes: number | null): Promise<string> {
  const small = `${file}.small.mp3`;
  await runProgram(
    ["ffmpeg", "-v", "error", "-nostdin", "-protocol_whitelist", "file", "-format_whitelist", "mp3,mov,mp4,m4a,aac,ogg,wav,flac,matroska,webm", "-i", file,
      "-t", String(MAX_MINUTES * 60), "-vn", "-ac", "1", "-ar", "16000", "-b:a", (minutes ?? MAX_MINUTES) <= 90 ? "32k" : "16k", small],
    10 * 60_000,
    withoutKeys(),
  );
  return small;
}

async function askService(l: Extract<Listener, { service: string }>, file: string, minutes: number | null, patience: number, get: typeof guardedFetch): Promise<string> {
  const big = Bun.file(file).size > MAX_UPLOAD;
  const canShrink = big && Bun.which("ffmpeg") !== null;
  const form = new FormData();
  const sent = canShrink ? await shrink(file, minutes) : file;
  form.append("file", new File([await Bun.file(sent).bytes()], `recording${extname(sent)}`));
  if (l.model) form.append("model", l.model);
  const packed = new Response(form);
  const type = packed.headers.get("content-type")!; // before the body: read after it, Bun names another boundary
  const { status, body } = await get(l.service, {
    post: await packed.bytes(),
    headers: { accept: "application/json", "content-type": type, ...(l.key ? { authorization: `Bearer ${l.key}` } : {}), ...l.headers },
    timeoutMs: patience,
    allowPrivate: true, // the person named this address
  });
  if (status === 401 || status === 403) throw new Error(`the service refused the key (HTTP ${status}): check CURIO_TRANSCRIBE_KEY in ${settingsFile()}`);
  if (status === 413 || (status === 400 && big && !canShrink)) throw new Error(`the recording is too big for the service${canShrink ? "" : ": install ffmpeg and curio makes it smaller"}`);
  const answer = new TextDecoder().decode(body);
  if (status !== 200) throw new Error(`the service answered HTTP ${status}: ${answer.slice(0, 150)}`);
  let text: unknown;
  try {
    text = JSON.parse(answer).text;
  } catch {}
  if (typeof text !== "string") throw new Error("the service answered 200 without a text: is this the address of an OpenAI-style transcription service?");
  return text;
}

async function hear(item: Item, listener: Listener, patience: number, get: typeof guardedFetch): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "curio-listen-"));
  try {
    const { status, body, url } = await get(item.audioUrl!, { maxBytes: MAX_BYTES, timeoutMs: 10 * 60_000 });
    if (status !== 200) throw new Error(`the recording answered HTTP ${status}`);
    const kind = extname(new URL(url).pathname).toLowerCase();
    const file = join(dir, `recording${SOUND.includes(kind) ? kind : ".mp3"}`); // services go by the name
    await Bun.write(file, body);
    const text = "program" in listener ? await runProgram([listener.program, file], patience) : await askService(listener, file, item.minutes, patience, get);
    const said = text.replace(WHISPER_TIMES, " ").replace(/\s+/g, " ").trim();
    const wrong = whatIsWrong(said, item.minutes);
    if (wrong) throw new Useless(wrong);
    return said;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A run that was cut off leaves its recording behind, up to 400 MB. */
async function sweep(): Promise<void> {
  for (const name of (await readdir(tmpdir())).filter((n) => /^curio-listen-\w{6}$/.test(n))) {
    const dir = join(tmpdir(), name);
    if (Date.now() - (await stat(dir)).mtimeMs > 864e5) await rm(dir, { recursive: true, force: true });
  }
}

/** Writes down what was said in each recording, one at a time. Returns what went wrong. */
export async function listen(db: Database, items: Item[], listener: Listener, patience = patienceMs, get = guardedFetch): Promise<{ title: string; reason: string }[]> {
  await sweep().catch(() => {});
  const failed: { title: string; reason: string }[] = [];
  for (const item of items) {
    try {
      item.transcript = await hear(item, listener, patience(item), get);
      db.run("update items set transcript = ? where id = ?", [item.transcript, item.id]);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (e instanceof Useless) db.run("update items set unheard = ? where id = ?", [reason, item.id]);
      failed.push({ title: item.title, reason });
    }
  }
  return failed;
}
