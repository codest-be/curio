import type { Database } from "bun:sqlite";
import { decodeFeed, htmlToText } from "./feed.ts";
import { guardedFetch } from "./net.ts";
import type { Item } from "./types.ts";

const MAX_CHARS = 400_000;
const MIN_WORDS = 40;
const MIN_WORDS_A_MINUTE = 80; // 26 real shows in Dutch and English had 146 to 221
const STRETCH = 3000;
const MAX_SQUEEZE = 4; // the same shows: 2.4 at most; Whisper repeating itself: over 30
const TIMING = /^(\d+:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->/;

type Segment = { body?: string; text?: string };
type CaptionTrack = { baseUrl: string; languageCode: string; kind?: string };
type AudioTrack = { audioTrackId?: string; captionTrackIndices?: number[] };
type Captions = { captionTracks?: CaptionTrack[]; audioTracks?: AudioTrack[] };

function join(lines: string[]): string {
  const said = lines.map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  return said.filter((l, i) => l !== said[i - 1]).join(" ").slice(0, MAX_CHARS);
}

function cues(raw: string): string {
  const spoken: string[] = [];
  for (const block of raw.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => TIMING.test(l.trim()));
    if (at >= 0) spoken.push(...lines.slice(at + 1).map(htmlToText));
  }
  return join(spoken);
}

/** What was said, as plain text, from any of the formats a podcast feed may link to. */
export function transcriptText(raw: string): string {
  const s = raw.replace(/^\uFEFF/, "").trim();
  if (/^[[{]/.test(s)) {
    let parsed: Segment[] | { segments?: Segment[] } | null = null;
    try {
      parsed = JSON.parse(s);
    } catch {} // "[Music] Welcome" is plain text
    if (parsed) return join((Array.isArray(parsed) ? parsed : parsed.segments ?? []).map((x) => String(x.body ?? x.text ?? "")));
  }
  return s.includes("-->") ? cues(s) : join(htmlToText(s).split("\n"));
}

/** Why this cannot be what was said in an episode of that length, or null when it can. */
export function whatIsWrong(said: string, minutes: number | null): string | null {
  const count = said.split(/\s+/).filter(Boolean).length;
  if (count < MIN_WORDS) return "almost nothing was heard";
  if (count < MIN_WORDS_A_MINUTE * (minutes ?? 0)) return `only ${count} words came back for ${minutes} minutes, so most of it is missing`;
  for (let at = 0; at + STRETCH <= said.length; at += STRETCH) {
    const stretch = Buffer.from(said.slice(at, at + STRETCH));
    if (stretch.length / Bun.gzipSync(stretch).length > MAX_SQUEEZE) return "it repeats the same words over and over";
  }
  return null;
}

/** YouTube lists dubbed languages too; the audio track whose id ends in ".4" is the original recording. */
export function originalTrack(c: Captions | undefined): CaptionTrack | null {
  const tracks = c?.captionTracks ?? [];
  const original = c?.audioTracks?.find((a) => a.audioTrackId?.endsWith(".4"));
  const lang = original?.audioTrackId?.split(/[-.]/)[0];
  const inLang = lang ? tracks.filter((t) => t.languageCode.split("-")[0] === lang) : [];
  const from = inLang.length ? inLang : original ? [] : tracks;
  return from.find((t) => t.kind !== "asr") ?? from[0] ?? null;
}

export function videoId(url: string): string | null {
  const u = new URL(url);
  if (!/^(www\.|m\.)?(youtube\.com|youtu\.be)$/.test(u.hostname)) return null;
  const id = u.hostname.endsWith("youtu.be") ? u.pathname.slice(1) : u.searchParams.get("v") ?? u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1];
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** YouTube gives captions only to its own apps, so this asks as one of them. A person can say no to that. */
export const captionsOn = () => process.env.CURIO_YOUTUBE_CAPTIONS?.toLowerCase() !== "off";

async function captions(id: string, get: typeof guardedFetch): Promise<string | null> {
  const answer = await get("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
    headers: { "content-type": "application/json" },
    post: JSON.stringify({ context: { client: { clientName: "ANDROID", clientVersion: "20.10.38" } }, videoId: id }),
  });
  if (answer.status !== 200) return null;
  const player = JSON.parse(new TextDecoder().decode(answer.body)) as { captions?: { playerCaptionsTracklistRenderer?: Captions } };
  const track = originalTrack(player.captions?.playerCaptionsTracklistRenderer);
  if (!track) return null;
  const url = new URL(track.baseUrl);
  url.searchParams.set("fmt", "json3");
  const { status, body } = await get(url.href);
  if (status !== 200) return null;
  const { events } = JSON.parse(new TextDecoder().decode(body)) as { events?: { segs?: { utf8?: string }[] }[] };
  return join((events ?? []).map((e) => (e.segs ?? []).map((x) => x.utf8 ?? "").join("")));
}

async function transcriptOf(item: Item, get: typeof guardedFetch): Promise<string | null> {
  if (item.transcriptUrl) {
    const { status, body, headers } = await get(item.transcriptUrl);
    return status === 200 ? transcriptText(decodeFeed(body, headers.get("content-type"))) : null;
  }
  const id = item.kind === "video" && captionsOn() ? videoId(item.url) : null;
  return id ? captions(id, get) : null;
}

/** Fills in what was said for episodes and videos. One that fails keeps its show notes. */
export async function fillTranscripts(db: Database, items: Item[], get = guardedFetch): Promise<void> {
  for (const item of items.filter((i) => i.kind !== "article" && !i.transcript)) {
    const text = await transcriptOf(item, get).catch(() => null);
    if (!text || (item.transcriptUrl && whatIsWrong(text, item.minutes))) continue; // such as a page that says "transcript coming soon"
    item.transcript = text;
    db.run("update items set transcript = ? where id = ?", [text, item.id]);
  }
}
