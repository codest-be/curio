import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import type { guardedFetch } from "../src/net.ts";
import { fillTranscripts, originalTrack, transcriptText, videoId } from "../src/transcript.ts";
import type { Item } from "../src/types.ts";

test("a WebVTT file gives only what was said", () => {
  const vtt = "WEBVTT\n\nNOTE made by hand\n\n1\n00:00:00.000 --> 00:00:02.000 align:start\n<v Ann>Hello &amp; welcome</v>\n\n00:02.000 --> 00:04.000\nHello &amp; welcome\n\n00:04.000 --> 00:06.000\nto the show";
  expect(transcriptText(vtt)).toBe("Hello & welcome to the show");
});

test("an SRT file with Windows line ends gives only what was said", () => {
  expect(transcriptText("1\r\n00:00:01,000 --> 00:00:02,500\r\nGoeiedag\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nen welkom\r\n")).toBe("Goeiedag en welkom");
});

test("both JSON shapes feeds use are read", () => {
  expect(transcriptText('{"version":"1.0.0","segments":[{"speaker":"A","startTime":0.5,"body":"One"},{"body":"two"}]}')).toBe("One two");
  expect(transcriptText('[{"start":0,"end":1,"text":"One"},{"start":1,"end":2,"text":"two"}]')).toBe("One two");
});

test("an HTML transcript loses its markup and scripts", () => {
  expect(transcriptText("<p>First thing.</p><script>alert(1)</script><p>Second thing.</p>")).toBe("First thing. Second thing.");
});

const track = (languageCode: string, kind?: string) => ({ baseUrl: "https://www.youtube.com/" + languageCode + (kind ?? ""), languageCode, kind });

test("the original recording wins over dubs listed first", () => {
  const captionTracks = [track("ar", "asr"), track("en", "asr"), track("nl", "asr")];
  expect(originalTrack({ captionTracks, audioTracks: [{ audioTrackId: "ar.10" }, { audioTrackId: "nl-NL.4" }] })?.languageCode).toBe("nl");
});

test("captions a person wrote win over automatic ones in the same language", () => {
  expect(originalTrack({ captionTracks: [track("en", "asr"), track("en")], audioTracks: [{ audioTrackId: "en-US.4" }] })?.kind).toBeUndefined();
});

test("no captions in the original language gives none, not a dub", () => {
  expect(originalTrack({ captionTracks: [track("ar", "asr")], audioTracks: [{ audioTrackId: "en-US.4" }] })).toBeNull();
  expect(originalTrack(undefined)).toBeNull();
});

test("a video's id is found in every kind of YouTube address, and nowhere else", () => {
  for (const u of ["https://www.youtube.com/watch?v=aircAruvnKk", "https://youtu.be/aircAruvnKk?t=3", "https://www.youtube.com/shorts/aircAruvnKk"]) expect(videoId(u)).toBe("aircAruvnKk");
  expect(videoId("https://www.youtube.com/@someone")).toBeNull();
  expect(videoId("https://evil.example/watch?v=aircAruvnKk")).toBeNull(); // only YouTube's own addresses
  expect(videoId("https://notyoutu.be/aircAruvnKk")).toBeNull();
});

test("a page that is no transcript is not taken for one", async () => {
  const db = new Database(":memory:");
  db.run("create table items (id text, transcript text)");
  const give = async (html: string) => {
    const item = { id: "e", kind: "episode", url: "https://p.example/1", transcriptUrl: "https://p.example/1.html", minutes: 30 } as Item;
    await fillTranscripts(db, [item], async (url) => ({ status: 200, url, headers: new Headers(), body: new TextEncoder().encode(html) }));
    return item.transcript;
  };
  expect(await give(`<nav>Home About</nav><p>${"Our transcript is coming soon, please check back later. ".repeat(20)}</p>`)).toBeUndefined();
  expect(await give(`<p>${Array.from({ length: 4000 }, (_, i) => ((i * 7919) % 99991).toString(36)).join(" ")}</p>`)).toStartWith("0 63z");
});

test("YouTube is asked for captions unless the person turned that off", async () => {
  const before = process.env.CURIO_YOUTUBE_CAPTIONS;
  const db = new Database(":memory:");
  db.run("create table items (id text, transcript text)");
  const asked: string[] = [];
  const get: typeof guardedFetch = async (url) => {
    asked.push(url);
    const answer = url.includes("youtubei") ? { captions: { playerCaptionsTracklistRenderer: { captionTracks: [track("en")] } } } : { events: [{ segs: [{ utf8: "Hello there" }] }] };
    return { status: 200, url, headers: new Headers(), body: new TextEncoder().encode(JSON.stringify(answer)) };
  };
  const video = () => ({ id: "v", kind: "video", url: "https://www.youtube.com/watch?v=aircAruvnKk" }) as Item;
  try {
    process.env.CURIO_YOUTUBE_CAPTIONS = "off";
    const off = video();
    await fillTranscripts(db, [off], get);
    expect([asked.length, off.transcript]).toEqual([0, undefined]);
    delete process.env.CURIO_YOUTUBE_CAPTIONS;
    const on = video();
    await fillTranscripts(db, [on], get);
    expect(on.transcript).toBe("Hello there");
  } finally {
    if (before === undefined) delete process.env.CURIO_YOUTUBE_CAPTIONS;
    else process.env.CURIO_YOUTUBE_CAPTIONS = before;
  }
});
