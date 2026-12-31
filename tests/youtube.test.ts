import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { fetchAll } from "../src/fetch.ts";
import type { NetOptions } from "../src/net.ts";

const CHANNEL = "UCabcdefghijklmnopqrstuv";
const FEED = `https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL}`;
const source = { url: FEED, label: null, allowPrivate: false };
const now = new Date("2026-12-31T05:30:00Z");
const videos: Record<string, { title: string; at: string; upcoming?: boolean }> = {
  aaaaaaaaaaa: { title: "Morgen pas", at: "2026-12-31T00:00:00-08:00", upcoming: true },
  bbbbbbbbbbb: { title: "De haven <b>slaapt</b> & wacht", at: "2026-12-30T12:00:00-08:00" },
  ccccccccccc: { title: "Net voor de vorige keer", at: "2026-12-30T02:00:00-08:00" },
  ddddddddddd: { title: "Oud", at: "2026-12-01T02:00:00-08:00" },
  eeeeeeeeeee: { title: "Nog ouder", at: "2026-11-01T02:00:00-08:00" },
};

let db: Database;
let asked: string[];
let feed: number;
let player: number;
const captions = process.env.CURIO_YOUTUBE_CAPTIONS;
beforeEach(() => {
  db = openDb(mkdtempSync(join(tmpdir(), "curio-youtube-")));
  db.run("insert into sources (url, last_ok_at) values (?, '2026-12-30T19:49:00.000Z')", [FEED]);
  [asked, feed, player] = [[], 503, 200];
  delete process.env.CURIO_YOUTUBE_CAPTIONS;
});
afterEach(() => {
  if (captions === undefined) delete process.env.CURIO_YOUTUBE_CAPTIONS;
  else process.env.CURIO_YOUTUBE_CAPTIONS = captions;
});

const get = async (url: string, opts: NetOptions = {}) => {
  const answer = (status: number, body: unknown) => ({ status, url, headers: new Headers(), body: new TextEncoder().encode(JSON.stringify(body)) });
  if (url === FEED) return asked.push("feed"), answer(feed, "busy");
  const about = JSON.parse(opts.post as string);
  if (url.includes("/browse")) {
    asked.push("list");
    expect(about.browseId).toBe(CHANNEL);
    const contents = Object.keys(videos).map((contentId) => ({ lockupViewModel: { contentId, title: "The translated title" } }));
    return answer(200, { contents, metadata: { channelMetadataRenderer: { title: "De Haven" } } });
  }
  asked.push(about.videoId[0]);
  const v = videos[about.videoId]!;
  return answer(player, { videoDetails: { title: v.title, shortDescription: "Over een haven.\nEn meer.", isUpcoming: v.upcoming }, microformat: { playerMicroformatRenderer: { publishDate: v.at } } });
};
const titles = () => (db.query("select title from items order by published_at desc").all() as { title: string }[]).map((r) => r.title);

test("when YouTube's feeds are down, a channel's new videos still come, with their own title, text and date", async () => {
  const report = await fetchAll(db, [source], now, get);
  expect(report).toMatchObject({ fetched: 1, newItems: 2, failed: [], skipped: [] });
  expect(asked).toEqual(["feed", "list", "a", "b", "c", "d"]); // the first old one ends it
  expect(titles()).toEqual(["De haven slaapt & wacht", "Net voor de vorige keer"]);
  expect(db.query("select url, source_name, kind, text, published_at from items limit 1").get()).toEqual({
    url: "https://www.youtube.com/watch?v=bbbbbbbbbbb", source_name: "De Haven", kind: "video", text: "Over een haven.\nEn meer.", published_at: "2026-12-30T20:00:00.000Z",
  });
  expect(db.query("select last_ok_at, rest_until from sources").get()).toEqual({ last_ok_at: now.toISOString(), rest_until: null });
});

test("a video that cannot be read leaves the channel unread, so none is lost", async () => {
  player = 500;
  const report = await fetchAll(db, [source], now, get);
  expect(report.skipped).toHaveLength(1);
  expect(titles()).toEqual([]);
  expect(db.query("select last_ok_at from sources").get()).toEqual({ last_ok_at: "2026-12-30T19:49:00.000Z" });
});

test("YouTube is not asked another way when it says slow down, or when the person said no", async () => {
  feed = 429;
  await fetchAll(db, [source], now, get);
  db.run("update sources set rest_until = null");
  feed = 503;
  process.env.CURIO_YOUTUBE_CAPTIONS = "off";
  await fetchAll(db, [source], now, get);
  expect(asked).toEqual(["feed", "feed"]);
});
