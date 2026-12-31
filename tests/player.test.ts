import { afterAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { openDb } from "../src/db";
import { player } from "../src/render/assets";
import { paragraphs, renderPages } from "../src/render/pages";
import { servePages } from "../src/share";
import { exampleEdition } from "./render-example";

const HOSTILE = `<script>alert(1)</script>"><img src=x onerror=alert(2)>`;
const edition = exampleEdition("2026-12-30");
const episode = edition.picks.find((p) => p.item.kind === "episode")!;
const video = edition.picks.find((p) => p.item.kind === "video")!;
episode.item.audioUrl = "http://sound.example/212.mp3";
episode.item.transcript = `The wind was loud that night. ${HOSTILE}`;
episode.writeUp = { itemId: episode.item.id, inShort: "Three visitors to a lighthouse.", takeaways: ["The lamp still turns."] };
video.item.url = "https://www.youtube.com/watch?v=abcdefghijk";
const pages = renderPages([edition]);
const page = pages[`item/${episode.item.id}.html`]!;

const dir = mkdtempSync(join(tmpdir(), "curio-player-"));
const db = openDb(dir);
for (const { item: i } of [episode, video])
  db.run("insert into items (id, url, source_url, source_name, title, teaser, text, kind, minutes, first_seen_at) values (?,?,?,?,?,?,?,?,?,?)", [i.id, i.url, i.sourceUrl, i.sourceName, i.title, i.teaser, i.text, i.kind, i.minutes, i.firstSeenAt]);
db.close();
const server = servePages(dir, 0);
afterAll(() => void server.stop(true));
const api = (path = "", init?: RequestInit) => fetch(new URL(`/api/progress${path}`, server.url), init);
const places = async () => (await api()).json();

/** One browser with a recording of 46 minutes. `answer` is what the page's server says; without it the page was opened from disk. */
function browser(answer?: (path: string, init: RequestInit) => Promise<Response>) {
  const store = new Map<string, string>();
  const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const open = async (html: string) => {
    const { document, Event } = parseHTML(html);
    const audio = document.querySelector("audio") as any;
    if (audio) Object.assign(audio, { currentTime: 0, readyState: 0, duration: NaN, paused: true, ended: false });
    const fetcher = (path: string, init: RequestInit) => answer!(path.replace(/^(\.\.\/)?api\/progress/, ""), init);
    new Function("document", "location", "localStorage", "fetch", "addEventListener", "navigator", "setInterval", player)(document, { protocol: answer ? "http:" : "file:" }, localStorage, fetcher, () => {}, {}, () => {});
    const settle = () => Bun.sleep(40);
    const happens = async (type: string, state = {}) => { Object.assign(audio, state); audio.dispatchEvent(new Event(type)); await settle(); };
    await settle();
    return {
      document, audio, happens,
      play: async () => { await happens("play", { paused: false }); await happens("loadedmetadata", { readyState: 1, duration: 46 * 60 }); },
      says: () => document.getElementById("player-place")!.textContent,
      heard: () => [...document.querySelectorAll("[data-heard]")].map((m) => m.textContent).filter(Boolean),
      click: async (el: any) => { el.dispatchEvent(new Event("click", { bubbles: true })); await settle(); },
    };
  };
  return { open, store };
}
const real = (path: string, init: RequestInit) => api(path, init);

test("an episode or video opens on a page of its own, an article on its own site", () => {
  const today = pages["index.html"]!;
  expect(today).toContain(`href="item/${episode.item.id}.html"`);
  expect(today).toContain(`href="item/${video.item.id}.html"`);
  expect(today).toContain(`href="${edition.picks[0]!.item.url}"`);
  expect(Object.keys(pages).filter((p) => p.startsWith("item/"))).toHaveLength(2);
  expect(page).toContain("The lamp still turns.");
  expect(page).toContain('src="https://sound.example/212.mp3"');
  expect(page).toContain(`href="${episode.item.url}"`);
});

test("the transcript is text, never markup", () => {
  expect(page).toContain("The wind was loud that night. &lt;script&gt;");
  expect(page).not.toContain("<script>alert");
  expect(page).not.toContain("<img src=x");
});

test("an id that is no file name gets no page", () => {
  const e = exampleEdition("2026-12-30");
  e.picks.find((p) => p.item.kind === "episode")!.item.id = "../../etc";
  expect(Object.keys(renderPages([e])).some((p) => p.includes(".."))).toBe(false);
});

test("without a transcript the page says so and shows the show notes, never the model's words", () => {
  const e = exampleEdition("2026-12-30");
  const pick = e.picks.find((p) => p.item.kind === "episode")!;
  pick.writeUp = { itemId: pick.item.id, inShort: "MODEL SUMMARY", takeaways: [] };
  const html = renderPages([e])[`item/${pick.item.id}.html`]!;
  expect(html).toContain("There is no transcript");
  expect(html).toContain("Three people who still visit the tower");
  expect(html).not.toContain("MODEL SUMMARY");
  expect(html).not.toContain("<audio");
});

test("paragraphs lose no words, with or without full stops, spaces or short sentences", () => {
  const sentence = "We went up the stairs and counted every one of them twice. ";
  for (const said of [sentence.repeat(100), "and then we said nothing ".repeat(200), "Short.", "", "灯塔很高".repeat(700)]) {
    const parts = paragraphs(said.trim());
    expect(parts.join("").replace(/\s/g, "")).toBe(said.replace(/\s/g, ""));
    expect(Math.max(0, ...parts.map((p) => p.length))).toBeLessThanOrEqual(1000);
  }
  expect(paragraphs(sentence.repeat(100).trim()).every((p) => p.endsWith("."))).toBe(true);
});

test("what the phone heard, the laptop continues, and the day's page says what is left", async () => {
  const phone = await browser(real).open(page);
  expect(phone.says()).toBe("");
  await phone.play();
  await phone.happens("pause", { currentTime: 754.6, paused: true });
  expect(await places()).toEqual({ [episode.item.id]: { seconds: 754, done: false } });

  const laptop = await browser(real).open(page);
  expect(laptop.says()).toContain("Continues at 12:34, on all your devices");
  await laptop.happens("pause"); // nothing was played yet, so nothing may overwrite the place
  await laptop.play();
  expect(laptop.audio.currentTime).toBe(754);
  await laptop.click(laptop.document.querySelector('[data-skip="-15"]'));
  expect(laptop.audio.currentTime).toBe(739);
  expect((await browser(real).open(pages["index.html"]!)).heard()).toEqual(["33 min left"]);

  await laptop.happens("ended", { currentTime: 2760, paused: true, ended: true });
  expect(await places()).toEqual({ [episode.item.id]: { seconds: 0, done: true } });
  expect((await browser(real).open(pages["index.html"]!)).heard()).toEqual(["Finished"]);
});

test("a page from disk, or from a server that only has files, keeps the place in the browser", async () => {
  for (const b of [browser(), browser(async () => new Response(null, { status: 404 }))]) {
    const first = await b.open(page);
    await first.play();
    await first.happens("pause", { currentTime: 60, paused: true });
    expect((await b.open(page)).says()).toContain("Continues at 01:00, in this browser");
  }
});

test("when Curio does not answer, the page says so, and the place is kept once it is back", async () => {
  let up = false;
  const b = browser((path, init) => (up ? real(path, init) : Promise.reject(new Error("offline"))));
  const p = await b.open(page);
  expect(p.says()).toContain("Curio did not answer");
  await p.play();
  await p.happens("pause", { currentTime: 100, paused: true });
  expect(p.says()).toContain("your place is not kept");
  expect(b.store.size).toBe(0);
  up = true;
  await p.happens("pause");
  expect(await places()).toEqual({ [episode.item.id]: { seconds: 100, done: false } });
});

test("YouTube is asked for nothing until the tap", async () => {
  const html = pages[`item/${video.item.id}.html`]!;
  expect(html).not.toContain("<iframe");
  const p = await browser(real).open(html);
  await p.click(p.document.querySelector("button[data-video]"));
  const frame = p.document.querySelector("iframe")!;
  expect(frame.getAttribute("src") ?? frame.src).toStartWith("https://www.youtube-nocookie.com/embed/abcdefghijk?");
});

test("the server takes only an item it knows and a sensible place, and no other website can change it", async () => {
  const before = await places();
  expect((await api("/nope/12", { method: "PUT" })).status).toBe(404);
  for (const at of ["-1", "1.5", "9999999", "x"]) expect((await api(`/${episode.item.id}/${at}`, { method: "PUT" })).status).toBe(405);
  const path = `/${episode.item.id}/12`;
  for (const method of ["GET", "POST", "DELETE", "OPTIONS"]) {
    const answer = await api(path, { method, headers: { origin: "https://evil.example", "access-control-request-method": "PUT" } });
    expect(answer.status).toBe(405);
    expect([...answer.headers.keys()].filter((k) => k.startsWith("access-control"))).toEqual([]);
  }
  expect(await places()).toEqual(before);
});
