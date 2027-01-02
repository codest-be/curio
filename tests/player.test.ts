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
const missed = { ...episode.item, id: "left-out", title: "Left out", url: "https://podcasters.example/left-out", audioUrl: "https://sound.example/left.mp3" };
edition.missed = [missed, { ...missed, id: "no-sound", url: "https://podcasters.example/no-sound", audioUrl: null }];
const pages = renderPages([edition]);
const path = `item/${episode.item.id}.html`;
const page = pages[path]!;

const dir = mkdtempSync(join(tmpdir(), "curio-player-"));
const db = openDb(dir);
for (const { item: i } of [episode, video])
  db.run("insert into items (id, url, source_url, source_name, title, teaser, text, kind, minutes, first_seen_at) values (?,?,?,?,?,?,?,?,?,?)", [i.id, i.url, i.sourceUrl, i.sourceName, i.title, i.teaser, i.text, i.kind, i.minutes, i.firstSeenAt]);
db.close();
const server = servePages(dir, 0);
afterAll(() => void server.stop(true));
const api = (path = "", init?: RequestInit) => fetch(new URL(`/api/progress${path}`, server.url), init);
const places = async () => (await api()).json();

/** One browser with recordings of 46 minutes. `answer` is what the page's server says; without it the pages were opened from disk. */
function browser(answer?: (path: string, init: RequestInit) => Promise<Response>) {
  const store = new Map<string, string>();
  const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const root = answer ? "http://curio.test/" : "file:///curio/site/";
  const open = async (path: string) => {
    const { document, Event } = parseHTML(pages[path]!);
    const left: string[] = []; // where the browser itself was sent, which stops the sound
    const location = Object.assign(new URL(path, root), { assign: (url: string) => void left.push(url), reload: () => void left.push("reload") });
    const entries: { url: string; state: unknown }[] = [{ url: location.href, state: null }];
    let at = 0;
    const history = {
      get state() { return entries[at]!.state; },
      replaceState: (state: unknown) => void (entries[at]!.state = state),
      pushState: (state: unknown, _: string, url: string) => { entries.splice(++at, Infinity, { url, state }); location.href = url; },
    };
    const handlers: Record<string, unknown> = {};
    let notified = () => {};
    const navigator = { serviceWorker: { addEventListener: (_: string, f: () => void) => void (notified = f) }, mediaSession: { metadata: null as unknown, setActionHandler: (name: string, f: unknown) => void (handlers[name] = f) } };
    const on = new Map<string, (e: object) => void>();
    Object.assign(document.documentElement, { scrollTop: 0 });
    const audio = document.querySelector("#player audio") as any;
    Object.assign(audio, { currentTime: 0, readyState: 0, duration: NaN, paused: true, ended: false, load: () => {} });
    audio.play = async () => { audio.paused = false; audio.dispatchEvent(new Event("play")); };
    audio.pause = () => { if (!audio.paused) { audio.paused = true; audio.dispatchEvent(new Event("pause")); } };
    const fetcher = async (url: string, init: RequestInit) => {
      if (url.startsWith(`${root}api/progress`)) return answer!(url.slice(`${root}api/progress`.length), init);
      const page = pages[url.slice(root.length)];
      return page ? new Response(page) : new Response(null, { status: 404 });
    };
    class DOMParser { parseFromString = (html: string) => parseHTML(html).document; }
    const world = { document, location, history, localStorage, fetch: fetcher, addEventListener: (type: string, f: (e: object) => void) => on.set(type, f), navigator, MediaMetadata: class { constructor(o: object) { Object.assign(this, o); } }, setInterval: () => {}, scrollTo: ({ top }: { top: number }) => void Object.assign(document.documentElement, { scrollTop: top }), innerHeight: 800, matchMedia: () => ({ matches: false }), DOMParser, Event };
    new Function(...Object.keys(world), player)(...Object.values(world));
    let inView = true;
    Object.defineProperty(document, "visibilityState", { get: () => (inView ? "visible" : "hidden") });
    const settle = () => Bun.sleep(40);
    const happens = async (type: string, state = {}) => { Object.assign(audio, state); audio.dispatchEvent(new Event(type)); await settle(); };
    /** Whether Curio took the click, or left it to the browser. */
    const click = async (el: any, keys = {}): Promise<boolean> => {
      const e = Object.assign(new Event("click", { bubbles: true, cancelable: true }), keys);
      el.dispatchEvent(e);
      await settle();
      return e.defaultPrevented;
    };
    await settle();
    return {
      document, audio, happens, click, left, location, navigator, handlers, entries: () => entries.length,
      play: async () => { await click(document.querySelector("button[data-play]")); await happens("loadedmetadata", { readyState: 1, duration: 46 * 60 }); },
      back: async () => { location.href = entries[--at]!.url; on.get("popstate")!({}); await settle(); },
      /** A tap on the notification of a new page. */
      notified: async () => { notified(); await settle(); },
      view: async (now: boolean) => { inView = now; document.dispatchEvent(new Event("visibilitychange")); await settle(); },
      /** Whether "Back to the top" is offered after scrolling to `y`. */
      scroll: (y: number) => { Object.assign(document.documentElement, { scrollTop: y }); on.get("scroll")!({}); return document.getElementById("top")!.hasAttribute("data-shown"); },
      /** What YouTube's frame, or another one, tells the page. */
      told: async (info: object, origin = "https://www.youtube-nocookie.com") => { on.get("message")!({ origin, source: (document.querySelector("iframe") as any)?.contentWindow, data: JSON.stringify({ event: "infoDelivery", info }) }); await settle(); },
      says: () => document.getElementById("player-place")!.textContent,
      heard: () => [...document.querySelectorAll("[data-heard]")].map((m) => m.textContent).filter(Boolean),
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
  expect(JSON.parse(parseHTML(page).document.querySelector("button[data-play]")!.getAttribute("data-play")!).sound).toBe("https://sound.example/212.mp3");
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
  expect(html).not.toContain("data-play=");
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
  const phone = await browser(real).open(path);
  expect(phone.document.getElementById("player")!.hasAttribute("hidden")).toBe(true);
  await phone.play();
  await phone.happens("pause", { currentTime: 754.6, paused: true });
  expect(await places()).toEqual({ [episode.item.id]: { seconds: 754, done: false } });

  const laptop = await browser(real).open(path);
  await laptop.play();
  expect(laptop.audio.currentTime).toBe(754);
  await laptop.click(laptop.document.querySelector('[data-skip="-15"]'));
  expect(laptop.audio.currentTime).toBe(739);
  expect((await browser(real).open("index.html")).heard()).toEqual(["33 min left"]);

  await laptop.happens("ended", { currentTime: 2760, paused: true, ended: true });
  expect(await places()).toEqual({ [episode.item.id]: { seconds: 0, done: true } });
  expect((await browser(real).open("index.html")).heard()).toEqual(["Finished"]);
});

test("a page from disk, or from a server that only has files, keeps the place in the browser", async () => {
  for (const b of [browser(), browser(async () => new Response(null, { status: 404 }))]) {
    const first = await b.open(path);
    await first.play();
    await first.happens("pause", { currentTime: 60, paused: true });
    const later = await b.open("index.html"); // the bar is there again, and waits
    expect(later.says()).toContain("Continues at 01:00, in this browser");
    expect(later.audio.getAttribute("src")).toBeNull();
    await later.happens("pause"); // nothing was played yet, so nothing may overwrite the place
    await later.click(later.document.getElementById("player-toggle"));
    await later.happens("loadedmetadata", { readyState: 1, duration: 2760 });
    expect(later.audio.currentTime).toBe(60);
  }
});

test("when Curio does not answer, the page says so, and the place is kept once it is back", async () => {
  let up = false;
  const b = browser((path, init) => (up ? real(path, init) : Promise.reject(new Error("offline"))));
  const p = await b.open(path);
  await p.play();
  await p.happens("pause", { currentTime: 100, paused: true });
  expect(p.says()).toContain("your place is not kept");
  expect(b.store.has("curio-progress")).toBe(false);
  up = true;
  await p.happens("pause");
  expect(await places()).toEqual({ [episode.item.id]: { seconds: 100, done: false } });
});

test("it plays on while you move through Curio, and Back finds the page as it was left", async () => {
  const sent: string[] = [];
  const p = await browser((path, init) => (init.method && sent.push(path), real(path, init))).open("index.html");
  const link = (href: string) => p.document.querySelector(`main a[href="${href}"], nav a[href="${href}"]`);
  const row = p.document.querySelector("main details")!;
  row.setAttribute("open", "");

  expect(await p.click(p.document.querySelector("a[data-listen]"))).toBe(true); // one tap plays it and opens its page
  await p.happens("loadedmetadata", { readyState: 1, duration: 2760 });
  expect([p.location.pathname, p.audio.paused]).toEqual([`/${path}`, false]);
  expect(p.document.getElementById("player")!.hasAttribute("data-own")).toBe(true);
  expect(await p.click(link("../saved/index.html"))).toBe(true);
  expect(p.location.pathname).toBe("/saved/index.html");
  expect(p.document.querySelector("nav a[aria-current]")!.textContent).toBe("Saved");
  expect(p.document.title).toContain("Saved");
  expect([p.document.querySelector("#player audio") === p.audio, p.audio.paused, p.left]).toEqual([true, false, []]);
  await p.happens("pause", { currentTime: 1500, paused: true });
  expect(sent).toEqual([`/${episode.item.id}/1500`]); // still the right address, two pages further
  await p.audio.play();

  await p.back();
  await p.back();
  expect(p.location.pathname).toBe("/index.html");
  expect(p.document.querySelector("main details") === row && row.hasAttribute("open")).toBe(true);
  expect(p.heard()).toEqual(["21 min left"]);

  await p.click(p.document.getElementById("player-close"));
  expect([p.audio.paused, p.audio.getAttribute("src"), p.document.getElementById("player")!.hasAttribute("hidden")]).toEqual([true, null, true]);
});

test("a tap on the notification goes to today, and the sound goes on", async () => {
  const p = await browser(real).open(path);
  await p.play();
  await p.notified();
  expect([p.location.pathname, p.audio.paused, p.left]).toEqual(["/index.html", false, []]);
  const places = p.entries();
  p.document.documentElement.scrollTop = 900;
  await p.notified(); // on today already
  expect([p.entries(), p.document.documentElement.scrollTop, p.left]).toEqual([places, 0, []]);
});

test("another site, a new tab and a page from disk are left to the browser, and a page that is gone does not stop the sound", async () => {
  const p = await browser(real).open("index.html");
  expect(await p.click(p.document.querySelector(`main a[href="${edition.picks[0]!.item.url}"]`))).toBe(false);
  expect(await p.click(p.document.querySelector(`main a[href="${path}"]`), { metaKey: true })).toBe(false);
  const disk = await browser().open("index.html");
  expect(await disk.click(disk.document.querySelector(`main a[href="${path}"]`))).toBe(false);

  await p.click(p.document.querySelector("a[data-listen]"));
  const gone = p.document.querySelector('nav a[href="../saved/index.html"]')!;
  gone.setAttribute("href", "../gone.html");
  await p.click(gone);
  expect([p.left, p.audio.paused, p.says()]).toEqual([[], false, "That page did not open. Try again."]);
  p.audio.pause();
  await p.click(gone);
  expect(p.left).toEqual(["http://curio.test/gone.html"]);
});

test("a second episode starts at its own place, and the first one keeps its own", async () => {
  const kept: string[] = [];
  const p = await browser(async (path, init) => (init.method ? (kept.push(path), new Response(null, { status: 204 })) : Response.json({ second: { seconds: 30, done: false } }))).open(path);
  await p.play();
  p.audio.currentTime = 900;
  const button = p.document.querySelector("button[data-play]")!;
  button.setAttribute("data-play", JSON.stringify({ id: "second", title: "B", source: "S", sound: "https://sound.example/b.mp3", minutes: 9 }));
  p.audio.readyState = 0; // what a new recording does
  await p.click(button);
  await p.happens("loadedmetadata", { readyState: 1, duration: 540 });
  expect(kept).toEqual([`/${episode.item.id}/900`]);
  expect([p.audio.getAttribute("src"), p.audio.currentTime, p.audio.paused]).toEqual(["https://sound.example/b.mp3", 30, false]);
  expect(p.document.getElementById("player-title")!.textContent).toBe("B");
});

test("the way back to the top is offered on the way up, and not at the top", async () => {
  const p = await browser(real).open("index.html");
  expect([300, 2000, 1900, 2100, 1000, 200].map(p.scroll)).toEqual([false, false, true, false, true, false]);
});

test("coming back to a page does not offer the way back to the top, and a link to the page you are on adds no place to go back to", async () => {
  const p = await browser(real).open("index.html");
  p.scroll(1000);
  await p.click(p.document.querySelector("nav a[href$='saved/index.html']"));
  p.scroll(1400);
  await p.back();
  expect(p.scroll(p.document.documentElement.scrollTop)).toBe(false); // the browser says it scrolled, to where it was left
  expect(p.document.documentElement.scrollTop).toBe(1000);
  const before = p.entries();
  await p.click(p.document.querySelector("nav a[href='index.html']"));
  expect(p.entries()).toBe(before);
});

test("a page left open overnight shows the new day when it comes back in view, or at a tap on Today, and the sound goes on", async () => {
  const yesterday = pages["index.html"]!;
  const next = exampleEdition("2026-12-31");
  next.builtAt = "2026-12-31T05:30:00.000Z";
  const today = renderPages([next, edition])["index.html"]!;
  const day = (p: { document: any }) => p.document.body.dataset.built;
  try {
    for (const wake of ["view", "tap"]) {
      pages["index.html"] = yesterday;
      const p = await browser(real).open("index.html");
      await p.click(p.document.querySelector("a[data-listen]"));
      await p.back();
      p.scroll(1000);
      await p.view(false);
      await p.view(true);
      expect([day(p), p.document.documentElement.scrollTop]).toEqual([edition.builtAt, 1000]); // the same day stays as it was left
      const main = p.document.querySelector("main");
      await p.view(false);
      pages["index.html"] = today;
      expect(p.document.querySelector("main")).toBe(main);
      const entries = p.entries();
      if (wake === "view") await p.view(true);
      else await p.click(p.document.querySelector("nav a[href='index.html']"));
      expect([day(p), p.document.documentElement.scrollTop, p.audio.paused, p.left, p.entries()]).toEqual([next.builtAt, 0, false, [], entries]);
    }
    pages["index.html"] = yesterday;
    const p = await browser(real).open("index.html");
    pages["index.html"] = today.replace(/data-look="[^"]*"/, 'data-look="newer"');
    await p.view(true);
    expect(p.left).toEqual(["reload"]); // Curio itself is newer too
  } finally {
    pages["index.html"] = yesterday;
  }
});

test("after the bar is closed, the lock screen shows and does nothing", async () => {
  const p = await browser(real).open(path);
  await p.play();
  expect(p.navigator.mediaSession.metadata).not.toBeNull();
  await p.click(p.document.getElementById("player-close"));
  expect([p.navigator.mediaSession.metadata, p.handlers.play]).toEqual([null, null]);
});

test("a recording on a private address is not offered, so the reader's browser is not sent there", () => {
  const e = exampleEdition("2026-12-29");
  const pick = e.picks.find((p) => p.item.kind === "episode")!;
  pick.item.audioUrl = "http://169.254.169.254/latest/x.mp3";
  const html = Object.values(renderPages([e])).join("");
  expect(html).not.toContain("169.254.169.254");
  pick.item.sourceUrl = "http://169.254.169.254/feed.xml"; // a feed a person opened with allow host: may serve its own recordings
  expect(Object.values(renderPages([e])).join("")).toContain("169.254.169.254");
});

test("YouTube is asked for nothing until the tap", async () => {
  const html = pages[`item/${video.item.id}.html`]!;
  expect(html).not.toContain("<iframe");
  const p = await browser(real).open(`item/${video.item.id}.html`);
  await p.click(p.document.querySelector("button[data-video]"));
  const frame = p.document.querySelector("iframe")!;
  expect(frame.getAttribute("src") ?? frame.src).toStartWith("https://www.youtube-nocookie.com/embed/abcdefghijk?");
});

test("a video plays on while you move through Curio, in the same frame, until you close it or play an episode", async () => {
  const own = `item/${video.item.id}.html`;
  const p = await browser(real).open(own);
  const el = (id: string) => p.document.getElementById(id)!;
  const floats = () => !el("video").hasAttribute("hidden") && !el("video").hasAttribute("data-docked");
  const button = p.document.querySelector("button[data-video]") as any;
  p.location.hash = "#page"; // "Skip to the page" was used
  button.getBoundingClientRect = () => ({ top: 200, left: 40, width: 640, height: 360 });
  await p.click(button);
  const frame = p.document.querySelector("iframe")!;
  const address = frame.src;
  const holder = frame.parentNode;
  expect([floats(), (el("video") as any).style.top, button.disabled]).toEqual([false, "200px", true]);

  await p.click(p.document.querySelector("nav a[href$='saved/index.html']"));
  await p.click(p.document.querySelector("nav a[href$='archive/index.html']"));
  expect([p.location.pathname, floats(), p.left]).toEqual(["/archive/index.html", true, []]);
  expect(el("video-title").textContent).toBe(video.item.title);
  expect(el("video-link").getAttribute("href") ?? (el("video-link") as any).href).toBe(`http://curio.test/${own}`);

  const gone = p.document.querySelector("nav a[href$='saved/index.html']")!;
  gone.setAttribute("href", "../gone.html");
  await p.click(gone);
  expect([p.left, el("video-says").textContent]).toEqual([[], "That page did not open. Try again."]);

  await p.back();
  await p.back();
  expect([floats(), el("video-says").textContent]).toEqual([false, ""]);
  expect([...p.document.querySelectorAll("iframe")]).toEqual([frame]);
  expect([frame.parentNode === holder, frame.src]).toEqual([true, address]); // moved or asked again, it would start over

  await p.click(el("video-close"));
  expect([p.document.querySelector("iframe"), el("video").hasAttribute("hidden"), button.disabled]).toEqual([null, true, false]);

  await p.click(button);
  await p.click(p.document.querySelector("nav a[href$='../index.html']"));
  await p.click(p.document.querySelector("a[data-listen]"));
  expect([p.document.querySelector("iframe"), el("video").hasAttribute("hidden"), p.audio.paused]).toEqual([null, true, false]);
});

test("a video goes on where it was stopped, on every device, and is finished once the end titles run", async () => {
  const own = `item/${video.item.id}.html`;
  const place = async () => ((await places()) as Record<string, unknown>)[video.item.id];
  const play = async () => {
    const p = await browser(real).open(own);
    await p.click(p.document.querySelector("button[data-video]"));
    return { ...p, from: new URL(p.document.querySelector("iframe")!.src).searchParams.get("start") };
  };
  const phone = await play();
  expect(phone.from).toBe("0");
  await phone.told({ duration: 540, currentTime: 0, playerState: 2 }); // nothing was seen yet
  await phone.told({ currentTime: 200, playerState: 2 }, "https://evil.example");
  expect(await place()).toBeUndefined();
  await phone.told({ currentTime: 125.4, playerState: 1 });
  await phone.click(phone.document.getElementById("video-close"));
  expect(await place()).toEqual({ seconds: 125, done: false });

  const laptop = await play();
  expect(laptop.from).toBe("125");
  expect((await browser(real).open("index.html")).heard()).toContain("7 min left");
  await laptop.told({ duration: 540, currentTime: 515, playerState: 2 });
  expect(await place()).toEqual({ seconds: 0, done: true });
  expect((await play()).from).toBe("0");
});

test("a newer Curio waits until the video is closed", async () => {
  const before = pages["index.html"]!;
  const p = await browser(real).open("index.html");
  await p.click(p.document.querySelector(`main a[href="item/${video.item.id}.html"]`));
  await p.click(p.document.querySelector("button[data-video]"));
  await p.back();
  try {
    pages["index.html"] = before.replace(/data-look="[^"]*"/, 'data-look="newer"').replace(/data-built="[^"]*"/, 'data-built="2026-12-31T05:30:00.000Z"');
    await p.view(true);
    expect([p.left, p.document.querySelectorAll("iframe").length]).toEqual([[], 1]);
  } finally {
    pages["index.html"] = before;
  }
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

test("an episode that was left out plays here too, and only its name in the bar goes to the publisher", async () => {
  const p = await browser(real).open("index.html");
  const link = p.document.querySelector(`.curio-missed a[href="${missed.url}"]`);
  expect(link.hasAttribute("target")).toBe(false); // or the bar could not take the click
  expect(await p.click(link, { metaKey: true })).toBe(false); // a new tab is still the browser's
  expect(await p.click(link)).toBe(true);
  expect([p.location.pathname, p.audio.paused, p.audio.getAttribute("src")]).toEqual(["/index.html", false, missed.audioUrl]);
  expect(p.document.getElementById("player-link")!.getAttribute("href")).toBe(missed.url);
  expect(await p.click(link)).toBe(true);
  expect(p.audio.paused).toBe(true);
  expect(await p.click(p.document.querySelector('.curio-missed a[href$="no-sound"]'))).toBe(false);
});
