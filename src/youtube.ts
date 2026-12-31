import { clip, type FeedEntry, htmlToText, MAX_TEXT, oneLine } from "./feed.ts";
import type { guardedFetch } from "./net.ts";

const MOST = 10;
const SLACK_MS = 24 * 3_600_000; // the feed can be a little behind, so look back past the last good read; known videos are ignored later

export const channelOf = (feedUrl: string) => /^https:\/\/www\.youtube\.com\/feeds\/videos\.xml\?channel_id=(UC[\w-]{22})$/.exec(feedUrl)?.[1] ?? null;

async function ask(what: "browse" | "player", about: object, get: typeof guardedFetch): Promise<any> {
  const { status, body } = await get(`https://www.youtube.com/youtubei/v1/${what}?prettyPrint=false`, {
    headers: { "content-type": "application/json" },
    post: JSON.stringify({ context: { client: { clientName: "WEB", clientVersion: "2.20251201.01.00" } }, ...about }),
  });
  if (status !== 200) throw new Error(`YouTube answered ${status}`);
  return JSON.parse(new TextDecoder().decode(body));
}

/**
 * A channel's newest videos without its feed: YouTube's feed service refuses everyone on many mornings, while the rest of YouTube works.
 * The list translates titles and has no dates, so each video is asked for by itself, up to the first one from before `since`.
 */
export async function newVideos(channel: string, since: string | null, get: typeof guardedFetch): Promise<{ name: string; items: FeedEntry[] }> {
  const list = await ask("browse", { browseId: channel, params: "EgZ2aWRlb3PyBgQKAjoA" }, get); // params: the Videos tab
  const ids = new Set([...JSON.stringify(list.contents ?? "").matchAll(/"contentId":"([\w-]{11})"/g)].map((m) => m[1]!));
  if (!ids.size) throw new Error("YouTube listed no videos");
  const from = since ? Date.parse(since) - SLACK_MS : 0;
  const items: FeedEntry[] = [];
  for (const id of [...ids].slice(0, MOST)) {
    const { videoDetails: video, microformat } = await ask("player", { videoId: id }, get);
    const published = Date.parse(microformat?.playerMicroformatRenderer?.publishDate);
    const title = clip(oneLine(String(video?.title ?? "")), 300);
    if (!title || Number.isNaN(published) || video.isUpcoming) continue;
    if (published < from) break;
    const text = htmlToText(String(video.shortDescription ?? "")).slice(0, MAX_TEXT);
    items.push({
      url: `https://www.youtube.com/watch?v=${id}`, title, teaser: clip(oneLine(text), 300), text, kind: "video", minutes: null,
      transcriptUrl: null, audioUrl: null, publishedAt: new Date(published).toISOString(),
    });
  }
  return { name: clip(oneLine(String(list.metadata?.channelMetadataRenderer?.title ?? "")), 80), items };
}
