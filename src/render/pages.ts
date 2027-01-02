import { listTitle } from "../../look/titles";
import { localDate } from "../edition";
import { asSaved, soundOf, type Saved } from "../saved";
import { videoId } from "../transcript";
import type { Day, Edition, Item, LastRun, Pick } from "../types";
import { css, look } from "./assets";
import { h, plain, raw, safeHref } from "./html";
import { sourceMark, sourcePlate } from "./mark";

type Html = ReturnType<typeof h>;
type Shown = { item: Item };
type Near = { date: string; href: string } | null;

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const STALE_HOURS = 26;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const dayOf = (date: string) => new Date(DATE.test(date) ? `${date}T12:00:00Z` : NaN);

export const dateWords = (date: string) => {
  const d = dayOf(date);
  return Number.isNaN(d.getTime()) ? date : `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};

const monthWords = (date: string) => {
  const d = dayOf(date);
  return Number.isNaN(d.getTime()) ? date : `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

const KINDS = [
  { kind: "article", name: "Article", todo: "to read" },
  { kind: "episode", name: "Episode", todo: "to hear" },
  { kind: "video", name: "Video", todo: "to watch" },
] as const;

const countTitle = (picks: Pick[], fresh: boolean) => {
  const n = picks.length;
  const only = KINDS.find((k) => picks.every((p) => p.item.kind === k.kind));
  return `${n < NUMBERS.length ? NUMBERS[n] : n}${fresh ? " new" : ""} ${only?.name ?? "Pick"}${n === 1 ? "" : "s"}`;
};

/** "3 to read, 5 to hear", or nothing when the title already says it. */
const mixOf = (picks: Pick[]) => {
  const parts = KINDS.map((k) => ({ n: picks.filter((p) => p.item.kind === k.kind).length, todo: k.todo })).filter((k) => k.n);
  return parts.length > 1 ? parts.map((k) => `${k.n} ${k.todo}`).join(", ") : "";
};

const clock = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const published = (pick: Shown, date: string) => {
  const d = new Date(pick.item.publishedAt ?? "");
  return Number.isNaN(d.getTime()) || localDate(d) === date ? null : `${d.getDate()} ${MONTHS[d.getMonth()]!.slice(0, 3)}`;
};

const length = (pick: Shown) => (pick.item.minutes ? `${pick.item.minutes} min` : null);

const kindLabel = (pick: Shown) => (pick.item.kind === "episode" ? "Episode" : pick.item.kind === "video" ? "Video" : null);

// Show notes are not what was said, so an episode or video gets the model's words only when they come from its transcript.
const wordsOf = ({ item, writeUp }: Pick) => {
  if (writeUp && (item.kind === "article" || item.transcript)) return { label: "In short", short: writeUp.inShort, points: writeUp.takeaways };
  const label = item.kind === "episode" ? "Show notes" : item.kind === "video" ? "Description" : "From the feed";
  return { label, short: item.teaser, points: [] as string[] };
};

const isSpoken = (item: Item) => item.kind !== "article" && /^[\w-]+$/.test(item.id); // the id becomes a file name

/** An article is read on its own site, an episode or video opens here. */
const placeOf = (item: Item, up: string) => {
  if (isSpoken(item)) return { href: `${up}item/${item.id}.html`, out: "" };
  const href = safeHref(item.url);
  return href ? { href, out: outOf(item) } : null;
};

/** On "Listen" the episode starts, and its page opens. */
const listen = (item: Item, left = false) => {
  const episode = soundOf(item, left);
  return episode ? h` data-listen="${JSON.stringify(episode)}"` : "";
};

const act = ({ item }: Pick) => (item.kind === "episode" ? "Listen" : item.kind === "video" ? "Watch" : "Read on site");

const OUT = raw(`rel="noopener noreferrer"`);
const NEW_TAB = raw(`target="_blank" rel="noopener noreferrer"`);
const outOf = (item: Item) => (item.kind === "article" ? NEW_TAB : OUT);

const chevron = (go = false) => h`<svg class="curio-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="${go ? "M4 2l4 4-4 4" : "M2 4l4 4 4-4"}"/></svg>`;

const meta = (pick: Shown & { why?: string }, date: string, why = false) => {
  const when = published(pick, date);
  const kind = kindLabel(pick);
  return h`<p class="today-meta"><span>${pick.item.sourceName}</span>${kind ? h`<span class="curio-kind">${kind}</span>` : ""}${length(pick) ? h`<span class="today-when">${length(pick)}</span>` : ""}${pick.item.kind !== "article" ? h`<span class="curio-heard" data-heard="${pick.item.id}" data-minutes="${pick.item.minutes ?? ""}"></span>` : ""}${when ? h`<span class="today-when">${when}</span>` : ""}</p>${why && pick.why ? h`<p class="today-why"><span>Why this? ${pick.why}</span></p>` : ""}`;
};

const saveButton = (saved: Saved | null, label = "") =>
  h`<button type="button" class="cs-button curio-save" data-variant="quiet"${label ? "" : raw(" data-icon-only")} aria-pressed="false" data-save="${JSON.stringify(saved)}" title="Save for later"${saved ? h` aria-label="Save for later: ${saved.title}"` : ""}><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 1h7v10L6 8.2 2.5 11z"/></svg>${label}</button>`;

const save = ({ item }: Shown, date: string | null, label = "") => {
  const saved = asSaved(item, date);
  return saved.url ? saveButton(saved, label) : "";
};

const points = (list: string[], cls: string) => (list.length ? h`<ul class="${cls}">${list.map((p) => h`<li>${p}</li>`)}</ul>` : "");

const lead = (pick: Pick, date: string, up: string) => {
  const { item } = pick;
  const to = placeOf(item, up);
  const words = wordsOf(pick);
  const plate = h`<span class="today-thumb">${raw(sourcePlate(item.sourceName))}</span>`;
  return h`<article class="today-lead"${item.title.length > 58 ? raw(" data-long") : ""} aria-labelledby="lead">
  ${to ? h`<a class="today-lead-plate" tabindex="-1" aria-hidden="true" href="${to.href}" ${to.out}>${plate}</a>` : h`<span class="today-lead-plate" aria-hidden="true">${plate}</span>`}
  <div class="today-lead-text">
    <h2 class="today-lead-title" id="lead">${to ? h`<a href="${to.href}" ${to.out}>${listTitle(item.title)}</a>` : listTitle(item.title)}</h2>
    ${meta(pick, date, true)}
    <p class="today-short"><span class="cs-sr-only">${words.label} </span>${plain(words.short, 300)}</p>
    ${points(words.points, "curio-points")}
    ${to ? h`<div class="today-signs"><a class="cs-button" data-variant="primary" href="${to.href}" ${to.out}${listen(item)}>${act(pick)}${length(pick) ? h`<span class="today-length">${length(pick)}</span>` : ""}</a>${save(pick, date, "Save")}</div>` : ""}
  </div>
</article>`;
};

const row = (pick: Pick, date: string, up: string, take = "") => {
  const { item } = pick;
  const to = placeOf(item, up);
  const words = wordsOf(pick);
  return h`<li class="today-item"><details class="curio-item">
  <summary class="today-row">
    <span class="today-mark"><span class="cs-row-thumb" aria-hidden="true">${raw(sourceMark(item.sourceName))}</span>${length(pick) ? h`<span class="today-mark-length">${length(pick)}</span>` : ""}</span>
    <div class="today-row-text"><h3 class="today-row-title">${listTitle(item.title)}</h3>${meta(pick, date)}${take ? h`<p class="curio-take">${take}</p>` : ""}</div>
    <span class="today-signs">${save(pick, date)}${chevron()}</span>
  </summary>
  <div class="curio-more">
    <p class="curio-label">${words.label}</p>
    <p class="curio-short">${plain(words.short, 500)}</p>
    ${points(words.points, "curio-points")}
    ${pick.why ? h`<p class="curio-why"><b>Why this?</b> ${pick.why}</p>` : ""}
    ${to ? h`<p class="today-words"><a class="cs-button" data-variant="link" href="${to.href}" ${to.out}${listen(item)}>${act(pick)}</a></p>` : ""}
  </div>
</details></li>`;
};

const rows = (picks: Pick[], day: Day | null, date: string, up: string) => {
  const list = (some: Pick[], takes = new Map<string, string>()) => h`<ol class="today-rows">${some.map((p) => row(p, date, up, takes.get(p.item.id)))}</ol>`;
  if (!day?.groups.length) return picks.length ? list(picks) : "";
  const named = new Set(day.groups.flatMap((g) => g.takes.map((t) => t.id)));
  const rest = picks.filter((p) => !named.has(p.item.id));
  const part = (title: string, content: Html) => h`<section><h2 class="today-part-title">${title}</h2>${content}</section>`;
  return h`${day.groups.map(({ label, takes }) => {
    const said = new Map(takes.map((t) => [t.id, t.take]));
    return part(label, list(picks.filter((p) => said.has(p.item.id)), said));
  })}${rest.length ? part("Also worth a look", list(rest)) : ""}`;
};

const missedRow = (item: Item, date: string) => {
  const url = safeHref(item.url);
  return h`<li class="today-item curio-line"><div class="curio-line-text"><h3 class="today-row-title">${url ? h`<a href="${url}" ${outOf(item)}${listen(item, true)}>${listTitle(item.title)}</a>` : listTitle(item.title)}</h3>${meta({ item }, date)}</div>${save({ item }, null)}</li>`;
};

const missed = ({ leftOut, missed: items, date }: Edition) => {
  const hint = "Miss something? Tell Claude what you want more of, or ask it why.";
  if (!items.length) return leftOut > 0 ? h`<p class="today-end-next">${leftOut} more didn’t make your stack. ${hint}</p>` : "";
  const unlisted = leftOut - items.length;
  return h`<details class="curio-missed"><summary><span>${leftOut} more didn’t make your stack</span>${chevron()}</summary>
    <p class="today-end-next">The nearest misses first. ${hint}</p>
    <ol class="today-rows">${items.map((i) => missedRow(i, date))}</ol>
    ${unlisted > 0 ? h`<p class="today-end-next">Not listed: ${unlisted}, muted or further down.</p>` : ""}
  </details>`;
};

// A static page cannot know the time, so this script inside it shows the banner when the build is older than 26 hours.
const STALE_SCRIPT = `(function(){var b=document.body.dataset.built,s=document.getElementById("stale");if(!b||!s)return;var h=(Date.now()-Date.parse(b))/36e5;if(!(h>${STALE_HOURS}))return;document.getElementById("stale-age").textContent=h<48?Math.round(h)+" hours":Math.floor(h/24)+" days";s.hidden=false})()`;

const OWL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#8fd0d3"/><path d="M22 6C32 14 40 16 50 16C60 16 68 14 78 6C82 18 82 30 81 44C80 58 74 72 50 72C26 72 20 58 19 44C18 30 18 18 22 6Z" fill="#0a2e38"/><g fill="#fafaf6"><circle cx="36" cy="37" r="13"/><circle cx="64" cy="37" r="13"/></g><g fill="#0a2e38"><circle cx="36" cy="37" r="6.5"/><circle cx="64" cy="37" r="6.5"/></g><path d="M44 45H56L50 58Z" fill="#f4c431"/><path d="M6 62C22 58 38 60 50 68C62 60 78 58 94 62V92C78 88 62 90 50 97C38 90 22 88 6 92Z" fill="#fafaf6"/><path d="M48 67H52V96H48Z" fill="#0a2e38"/></svg>`;
export const favicon = `data:image/svg+xml,${encodeURIComponent(OWL_SVG)}`;

const RATES = ["0.8", "1", "1.2", "1.5", "1.75", "2"];
const PLAY = h`<svg class="curio-play-mark" viewBox="0 0 24 24" aria-hidden="true"><path class="curio-when-paused" d="M7 4l13 8-13 8z"/><path class="curio-when-playing" d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>`;

const skip = (seconds: number) => h`<button type="button" class="cs-button" data-variant="quiet" data-skip="${seconds}" aria-label="${seconds < 0 ? "Back" : "Forward"} 15 seconds"${seconds > 0 ? raw(" data-roomy") : ""}>${seconds < 0 ? "−" : "+"}15</button>`;

const closeButton = (id: string, label: string) => h`<button type="button" class="cs-button" data-variant="quiet" data-icon-only id="${id}" aria-label="${label}"><svg class="curio-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg></button>`;

// Empty until an episode or video plays: look/player.js fills them, and keeps them while the page above changes.
const PLAYER = h`<section class="curio-float" id="video" aria-label="Video" hidden>
  <div class="curio-float-head"><a class="cs-playerbar-now" id="video-link"><span class="cs-playerbar-title" id="video-title"></span><span class="cs-playerbar-source" id="video-says" role="status"></span></a>${closeButton("video-close", "Close the video")}</div>
</section>
<section class="cs-playerbar" id="player" aria-label="Player" hidden>
  <audio preload="none"></audio>
  <div class="cs-playerbar-line" aria-hidden="true"></div>
  <div class="cs-playerbar-inner">
    <a class="cs-playerbar-now" id="player-link"><span class="cs-playerbar-title" id="player-title"></span><span class="cs-playerbar-source" id="player-place" role="status"></span></a>
    <div class="cs-playerbar-controls" role="group" aria-label="Playback">${skip(-15)}<button type="button" class="cs-button" data-variant="primary" data-icon-only id="player-toggle" aria-label="Play">${PLAY}</button>${skip(15)}</div>
    <div class="cs-playerbar-scrub" data-roomy><span id="player-now" aria-hidden="true"></span><input type="range" id="player-at" min="0" step="1" value="0" aria-label="Position"><span id="player-all" aria-hidden="true"></span></div>
    <label class="cs-playerbar-speed" data-roomy><span class="cs-sr-only">Speed</span><select id="player-rate">${RATES.map((r) => h`<option value="${r}">${r}×</option>`)}</select></label>
    ${closeButton("player-close", "Close the player")}
  </div>
</section>`;

type Frame = { title: string; depth: 0 | 1; current: "today" | "saved" | "history" | "earlier" | ""; body: Html; built?: string; trouble?: LastRun | null };

const shell = ({ title, depth, current, body, built, trouble }: Frame) => {
  const up = depth ? "../" : "";
  const link = (path: string, label: string, key: Frame["current"]) => h`<a class="cs-bar-link" href="${up + path}index.html"${current === key ? raw(' aria-current="page"') : ""}>${label}</a>`;
  return h`<!doctype html>
<html lang="en" data-look="${look}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<title>${title}</title>
<link rel="icon" href="${favicon}">
<link rel="apple-touch-icon" href="${up}assets/apple-touch-icon.png">
<link rel="manifest" href="${up}assets/manifest.json">
<meta name="apple-mobile-web-app-title" content="Curio">
<meta name="apple-mobile-web-app-capable" content="yes">
<style>${raw(css(up))}</style>
</head>
<body class="curio"${built ? h` data-built="${built}"` : ""}>
<a class="cs-skip" href="#page">Skip to the page</a>
<header class="cs-bar"><div class="cs-bar-inner">
  <div class="cs-bar-lead"><a href="${up}index.html"><span class="cs-wordmark" data-size="sm" role="img" aria-label="CurioStack"><span aria-hidden="true"><b>Curio</b>Stack</span></span></a></div>
  <nav class="cs-bar-nav" aria-label="Pages">${link("", "Today", "today")}${link("saved/", "Saved", "saved")}${link("history/", "History", "history")}${link("archive/", "Earlier", "earlier")}</nav>
</div></header>
${trouble ? h`<aside class="curio-stale" role="status"><b>The last run failed</b>, on ${dateWords(localDate(new Date(trouble.at)))} at ${clock(trouble.at)}: ${trouble.reason}</aside>` : h`<aside class="curio-stale" id="stale" role="status" hidden><b>This page is out of date.</b> It was built <span id="stale-age"></span> ago. The machine that makes it may be off. On that machine, <code>curio doctor</code> says more.</aside>`}
<main class="cs-page" id="page" tabindex="-1"><div class="home">
${body}
</div></main>
<button type="button" class="cs-totop" id="top" title="Back to the top" aria-label="Back to the top"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14M12 20V9M6 15l6-6 6 6"/></svg></button>
${PLAYER}
${built && !trouble ? h`<script>${raw(STALE_SCRIPT)}</script>` : ""}
<script src="${up}assets/player.js" data-progress="${up}api/progress"></script>
<script src="${up}assets/saved.js" data-api="${up}api/saved"></script>
<script src="${up}assets/notify.js" data-push="${up}api/push"></script>
</body>
</html>
`.text;
};

const buildLine = (e: Edition) =>
  h`<footer class="curio-foot"><p><b>Built ${clock(e.builtAt)}</b> · write-ups: ${e.writeUps}${e.writeUpNote ? ` (${e.writeUpNote})` : ""}</p><p>Links you have opened turn a quieter colour. Your browser keeps that, this page does not.</p></footer>`;

// look/notify.js shows this where notifications can work, and fills in the words.
const NOTIFY = h`<div class="curio-notify" id="notify" hidden><button type="button" class="cs-button" id="notify-toggle"></button><p class="today-end-next" id="notify-says" role="status"></p></div>`;

const editionBody = (e: Edition, today: boolean, earlier: Near, later: Near, up: string) => {
  const picks = [...e.picks].sort((a, b) => a.position - b.position);
  const [first, ...rest] = picks;
  const quiet = picks.length === 0;
  const failed = e.failedSources.map((s) => `${s.name} (${s.reason})`).join(", ");
  return h`<header class="cs-page-head today-field"${quiet ? raw(" data-bare") : ""}>
  <div class="today-count"><div class="cs-masthead"><p class="cs-eyebrow">${dateWords(e.date)}${mixOf(picks) ? ` · ${mixOf(picks)}` : ""}</p><h1 class="cs-greeting">${quiet ? (today ? "Today" : "Quiet day") : (e.day?.headline ?? countTitle(picks, today))}</h1>${e.day ? h`<p class="curio-throughline">${e.day.throughline}</p>` : ""}</div></div>
  ${first ? lead(first, e.date, up) : ""}
</header>
<div class="today-list">
  ${rows(rest, e.day, e.date, up)}
  <footer class="today-end">
    <h2 class="today-end-title">${quiet ? "Nothing new today." : "That’s your stack."}</h2>
    ${missed(e)}
    ${failed ? h`<p class="today-end-next">Could not reach: ${failed}.</p>` : ""}
    ${e.busySources.length ? h`<p class="today-end-next">Not read, because the site was too busy: ${e.busySources.join(", ")}. Curio asks again the next morning.</p>` : ""}
    <div class="today-words">
      ${earlier ? h`<a class="cs-button" data-variant="link" href="${up + earlier.href}">${today ? "Yesterday’s edition" : "Earlier"}: ${dateWords(earlier.date)}</a>` : ""}
      ${later ? h`<a class="cs-button" data-variant="link" href="${up + later.href}">Later: ${dateWords(later.date)}</a>` : ""}
      <a class="cs-button" data-variant="link" href="${up}archive/index.html">All editions</a>
    </div>
    ${today ? NOTIFY : ""}
  </footer>
</div>
${buildLine(e)}`;
};

const EMPTY = h`<header class="cs-page-head today-field" data-bare><div class="today-count"><div class="cs-masthead"><p class="cs-eyebrow">No edition yet</p><h1 class="cs-greeting">Today</h1></div></div></header>
<div class="today-list"><footer class="today-end"><h2 class="today-end-title">Nothing built yet.</h2><p class="today-end-next">This page fills in after the first good run. On the machine that makes it, that is <code>curio up</code>.</p></footer></div>`;

const archiveBody = (editions: Edition[]) => {
  let month = "";
  const rows = editions.map((e) => {
    const first = [...e.picks].sort((a, b) => a.position - b.position)[0];
    const heading = monthWords(e.date) === month ? "" : ((month = monthWords(e.date)), h`<li class="curio-month"><h2 class="today-part-title">${month}</h2></li>`);
    return h`${heading}<li class="today-item"><a class="today-row" href="../${e.date}/index.html">
    <span class="today-mark"><span class="cs-row-thumb" aria-hidden="true">${raw(sourceMark(first?.item.sourceName ?? "Curio"))}</span></span>
    <div class="today-row-text"><h3 class="today-row-title">${dateWords(e.date)}</h3><p class="today-meta"><span>${countTitle(e.picks, false)}</span>${first ? h`<span class="curio-lead">${listTitle(first.item.title)}</span>` : ""}</p></div>
    <span class="today-signs">${chevron(true)}</span></a></li>`;
  });
  return h`<header class="cs-page-head today-field" data-bare><div class="today-count"><div class="cs-masthead"><p class="cs-eyebrow">Every morning, kept</p><h1 class="cs-greeting">Earlier</h1></div></div></header>
<div class="today-list"><ol class="today-rows">${rows}</ol></div>
${editions[0] ? buildLine(editions[0]) : ""}`;
};

/** What was said is stored as one line: a new paragraph after some 400 characters, at the end of a sentence when there is one. */
export const paragraphs = (said: string): string[] => said.match(/\S.{0,399}$|\S.{399,899}?[.!?…]["'”’»)]*(?=\s|$)|\S.{0,899}(?=\s|$)|\S{900}/gsu) ?? [];

const playerOf = ({ item }: Pick) => {
  const video = item.kind === "video" && safeHref(item.url) ? videoId(item.url) : null;
  if (video) return h`<button type="button" class="curio-video" data-video="${video}" data-item="${item.id}" aria-label="Play video: ${listTitle(item.title)}">${raw(sourcePlate(item.sourceName))}<span class="cs-button" data-variant="primary">Play video</span></button>`;
  const episode = soundOf(item);
  if (!episode) return "";
  return h`<div class="curio-play"><button type="button" class="cs-button" data-variant="primary" data-play="${JSON.stringify(episode)}">${PLAY}<span>Listen${item.minutes ? h` <span class="today-length">${item.minutes} min</span>` : ""}</span><span>Pause</span></button><noscript><audio controls preload="none" src="${episode.sound}"></audio></noscript></div>`;
};

const itemBody = (pick: Pick, date: string) => {
  const { item } = pick;
  const url = safeHref(item.url);
  const words = wordsOf(pick);
  const notes = item.transcript ? "" : item.text.trim() || item.teaser;
  const player = playerOf(pick);
  const video = item.kind === "video";
  return h`<header class="cs-page-head today-field curio-item-head" data-bare>
  <span class="curio-item-mark" aria-hidden="true">${raw(sourceMark(item.sourceName))}</span>
  <div><h1 class="cs-greeting">${listTitle(item.title)}</h1>${meta(pick, date)}
  <div class="today-signs">${video ? "" : player}${save(pick, date, "Save")}${url ? h`<a class="cs-button" data-variant="link" href="${url}" ${OUT}>${videoId(url) ? "Open on YouTube" : "Open on the publisher’s site"}</a>` : ""}</div></div>
</header>
<article class="curio-item-page">
  ${video ? player : ""}
  ${item.transcript && pick.writeUp ? h`<section class="curio-digest"><h2>${words.label}</h2><div><p class="curio-short">${words.short}</p>${points(words.points, "curio-points")}</div></section>` : ""}
  ${item.transcript
    ? h`<section class="curio-said"><h2>What was said</h2><div><p class="curio-why">Often written down by a machine, so a name or number can be wrong.</p>${paragraphs(item.transcript).map((p) => h`<p>${p}</p>`)}</div></section>`
    : h`<section class="curio-said"><h2>${words.label}</h2><div><p class="curio-why">There is no transcript of this one.</p>${paragraphs(plain(notes, 20_000)).map((p) => h`<p>${p}</p>`)}</div></section>`}
  <p class="today-words"><a class="cs-button" data-variant="link" href="../${date}/index.html">Back to ${dateWords(date)}</a></p>
</article>`;
};

// What is saved or was played is only known in the browser: look/saved.js fills this in.
const list = (title: string, eyebrow: Html, parts: [string, string][], none: Html, past = false) => h`<header class="cs-page-head today-field" data-bare><div class="today-count"><div class="cs-masthead">${eyebrow}<h1 class="cs-greeting">${title}</h1></div></div></header>
<div class="today-list"${past ? raw(' id="history"') : ""}>
  ${parts.map(([kind, title]) => h`<section data-kind="${kind}" hidden><h2 class="today-part-title">${title}</h2><ol class="today-rows"></ol></section>`)}
  <noscript><footer class="today-end"><h2 class="today-end-title">${title} needs scripts.</h2><p class="today-end-next">Turn scripts on for this page to see your list.</p></footer></noscript>
  <footer class="today-end" id="saved-none" hidden>${none}</footer>
  <footer class="today-end" id="saved-failed" role="alert" hidden><h2 class="today-end-title">Your list did not load.</h2><p class="today-end-next">Curio did not answer. Reload this page to try again.</p></footer>
</div>
<template id="saved-row"><li class="today-item curio-saved"><div class="curio-saved-text"><h3 class="today-row-title"><a data-at="title" ${OUT}></a></h3><p class="today-meta"><span data-at="source"></span><span data-at="length"></span><span class="curio-heard" data-at="heard"></span><a data-at="day">Summary</a></p></div>${saveButton(null)}</li></template>`;

const SAVED = list("Saved", h`<p class="cs-eyebrow" id="saved-where">For later</p>`, [["article", "To read"], ["episode", "To listen"], ["video", "To watch"]],
  h`<h2 class="today-end-title">Nothing saved yet.</h2><p class="today-end-next">Tap the bookmark next to an article, episode or video to keep it for later.</p>`);
const HISTORY = list("History", h`<p class="cs-eyebrow">What you played, the latest first</p>`, [["unfinished", "Not finished"], ["episode", "Listened"], ["video", "Watched"]],
  h`<h2 class="today-end-title">Nothing played yet.</h2><p class="today-end-next">An episode or video you play shows up here, at the place where you stopped. Only the page that <code>curio serve</code> or <code>curio share</code> shows keeps this list.</p>`, true);

// Pure: editions in, files out. Keys are paths inside site/. An edition whose date is not YYYY-MM-DD is skipped, since the date becomes a folder name.
export function renderPages(all: Edition[], trouble: LastRun | null = null): Record<string, string> {
  const editions = all.filter((e) => DATE.test(e.date)).sort((a, b) => b.date.localeCompare(a.date));
  const near = (e: Edition | undefined): Near => (e ? { date: e.date, href: `${e.date}/index.html` } : null);
  const latest = editions[0];
  const files: Record<string, string> = {
    "index.html": shell(
      latest
        ? { title: "Today · CurioStack", depth: 0, current: "today", built: latest.builtAt, trouble, body: editionBody(latest, true, near(editions[1]), null, "") }
        : { title: "Today · CurioStack", depth: 0, current: "today", trouble, body: EMPTY },
    ),
    "archive/index.html": shell({ title: "Earlier · CurioStack", depth: 1, current: "earlier", built: latest?.builtAt, body: archiveBody(editions) }),
  };
  files["saved/index.html"] = shell({ title: "Saved · CurioStack", depth: 1, current: "saved", body: SAVED });
  files["history/index.html"] = shell({ title: "History · CurioStack", depth: 1, current: "history", body: HISTORY });
  editions.forEach((e, i) => {
    files[`${e.date}/index.html`] = shell({ title: `${dateWords(e.date)} · CurioStack`, depth: 1, current: "", body: editionBody(e, false, near(editions[i + 1]), near(editions[i - 1]), "../") });
  });
  // ponytail: every run writes them all again, some 100 KB each; keep the old ones when a year of them gets slow
  for (const e of [...editions].reverse())
    for (const p of e.picks.filter((p) => isSpoken(p.item))) files[`item/${p.item.id}.html`] = shell({ title: `${listTitle(p.item.title)} · CurioStack`, depth: 1, current: "", body: itemBody(p, e.date) });
  return files;
}
