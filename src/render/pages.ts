import { listTitle } from "../../look/titles";
import { localDate } from "../edition";
import { asSaved, type Saved } from "../saved";
import type { Day, Edition, Item, LastRun, Pick } from "../types";
import { css } from "./assets";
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

const act = ({ item }: Pick) => (item.kind === "episode" ? "Listen" : item.kind === "video" ? "Watch" : "Read on site");

const OUT = raw(`rel="noopener noreferrer"`);

const chevron = (go = false) => h`<svg class="curio-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="${go ? "M4 2l4 4-4 4" : "M2 4l4 4 4-4"}"/></svg>`;

const meta = (pick: Shown & { why?: string }, date: string, why = false) => {
  const when = published(pick, date);
  const kind = kindLabel(pick);
  return h`<p class="today-meta"><span>${pick.item.sourceName}</span>${kind ? h`<span class="curio-kind">${kind}</span>` : ""}${length(pick) ? h`<span class="today-when">${length(pick)}</span>` : ""}${when ? h`<span class="today-when">${when}</span>` : ""}</p>${why && pick.why ? h`<p class="today-why"><span>Why this? ${pick.why}</span></p>` : ""}`;
};

const saveButton = (saved: Saved | null, label = "") =>
  h`<button type="button" class="cs-button curio-save" data-variant="quiet"${label ? "" : raw(" data-icon-only")} aria-pressed="false" data-save="${JSON.stringify(saved)}" title="Save for later"${saved ? h` aria-label="Save for later: ${saved.title}"` : ""}><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 1h7v10L6 8.2 2.5 11z"/></svg>${label}</button>`;

const save = ({ item }: Shown, date: string | null, label = "") => {
  const saved = asSaved(item, date);
  return saved.url ? saveButton(saved, label) : "";
};

const points = (list: string[], cls: string) => (list.length ? h`<ul class="${cls}">${list.map((p) => h`<li>${p}</li>`)}</ul>` : "");

const lead = (pick: Pick, date: string) => {
  const { item } = pick;
  const url = safeHref(item.url);
  const words = wordsOf(pick);
  const plate = h`<span class="today-thumb">${raw(sourcePlate(item.sourceName))}</span>`;
  return h`<article class="today-lead"${item.title.length > 58 ? raw(" data-long") : ""} aria-labelledby="lead">
  ${url ? h`<a class="today-lead-plate" tabindex="-1" aria-hidden="true" href="${url}" ${OUT}>${plate}</a>` : h`<span class="today-lead-plate" aria-hidden="true">${plate}</span>`}
  <div class="today-lead-text">
    <h2 class="today-lead-title" id="lead">${url ? h`<a href="${url}" ${OUT}>${listTitle(item.title)}</a>` : listTitle(item.title)}</h2>
    ${meta(pick, date, true)}
    <p class="today-short"><span class="cs-sr-only">${words.label} </span>${plain(words.short, 300)}</p>
    ${points(words.points, "curio-points")}
    ${url ? h`<div class="today-signs"><a class="cs-button" data-variant="primary" href="${url}" ${OUT}>${act(pick)}${length(pick) ? h`<span class="today-length">${length(pick)}</span>` : ""}</a>${save(pick, date, "Save")}</div>` : ""}
  </div>
</article>`;
};

const row = (pick: Pick, date: string, take = "") => {
  const { item } = pick;
  const url = safeHref(item.url);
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
    ${url ? h`<p class="today-words"><a class="cs-button" data-variant="link" href="${url}" ${OUT}>${act(pick)}</a></p>` : ""}
  </div>
</details></li>`;
};

const rows = (picks: Pick[], day: Day | null, date: string) => {
  const list = (some: Pick[], takes = new Map<string, string>()) => h`<ol class="today-rows">${some.map((p) => row(p, date, takes.get(p.item.id)))}</ol>`;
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
  return h`<li class="today-item curio-line"><div class="curio-line-text"><h3 class="today-row-title">${url ? h`<a href="${url}" ${OUT}>${listTitle(item.title)}</a>` : listTitle(item.title)}</h3>${meta({ item }, date)}</div>${save({ item }, null)}</li>`;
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

// A static page cannot know the time, so this is the one script: it shows the banner when the build is older than 26 hours.
const STALE_SCRIPT = `(function(){var b=document.body.dataset.built,s=document.getElementById("stale");if(!b||!s)return;var h=(Date.now()-Date.parse(b))/36e5;if(!(h>${STALE_HOURS}))return;document.getElementById("stale-age").textContent=h<48?Math.round(h)+" hours":Math.floor(h/24)+" days";s.hidden=false})()`;

const OWL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#8fd0d3"/><path d="M22 6C32 14 40 16 50 16C60 16 68 14 78 6C82 18 82 30 81 44C80 58 74 72 50 72C26 72 20 58 19 44C18 30 18 18 22 6Z" fill="#0a2e38"/><g fill="#fafaf6"><circle cx="36" cy="37" r="13"/><circle cx="64" cy="37" r="13"/></g><g fill="#0a2e38"><circle cx="36" cy="37" r="6.5"/><circle cx="64" cy="37" r="6.5"/></g><path d="M44 45H56L50 58Z" fill="#f4c431"/><path d="M6 62C22 58 38 60 50 68C62 60 78 58 94 62V92C78 88 62 90 50 97C38 90 22 88 6 92Z" fill="#fafaf6"/><path d="M48 67H52V96H48Z" fill="#0a2e38"/></svg>`;
export const favicon = `data:image/svg+xml,${encodeURIComponent(OWL_SVG)}`;

type Frame = { title: string; depth: 0 | 1; current: "today" | "saved" | "earlier" | ""; body: Html; built?: string; trouble?: LastRun | null };

const shell = ({ title, depth, current, body, built, trouble }: Frame) => {
  const up = depth ? "../" : "";
  const link = (path: string, label: string, key: Frame["current"]) => h`<a class="cs-bar-link" href="${up + path}index.html"${current === key ? raw(' aria-current="page"') : ""}>${label}</a>`;
  return h`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<title>${title}</title>
<link rel="icon" href="${favicon}">
<link rel="apple-touch-icon" href="${up}assets/apple-touch-icon.png">
<meta name="apple-mobile-web-app-title" content="Curio">
<meta name="apple-mobile-web-app-capable" content="yes">
<style>${raw(css(up))}</style>
</head>
<body class="curio"${built ? h` data-built="${built}"` : ""}>
<a class="cs-skip" href="#page">Skip to the page</a>
<header class="cs-bar"><div class="cs-bar-inner">
  <div class="cs-bar-lead"><a href="${up}index.html"><span class="cs-wordmark" data-size="sm" role="img" aria-label="CurioStack"><span aria-hidden="true"><b>Curio</b>Stack</span></span></a></div>
  <nav class="cs-bar-nav" aria-label="Pages">${link("", "Today", "today")}${link("saved/", "Saved", "saved")}${link("archive/", "Earlier", "earlier")}</nav>
</div></header>
${trouble ? h`<aside class="curio-stale" role="status"><b>The last run failed</b>, on ${dateWords(localDate(new Date(trouble.at)))} at ${clock(trouble.at)}: ${trouble.reason}</aside>` : h`<aside class="curio-stale" id="stale" role="status" hidden><b>This page is out of date.</b> It was built <span id="stale-age"></span> ago. The machine that makes it may be off. On that machine, <code>curio doctor</code> says more.</aside>`}
<main class="cs-page" id="page" tabindex="-1"><div class="home">
${body}
</div></main>
${built && !trouble ? h`<script>${raw(STALE_SCRIPT)}</script>` : ""}
<script src="${up}assets/saved.js" data-api="${up}api/saved"></script>
</body>
</html>
`.text;
};

const buildLine = (e: Edition) =>
  h`<footer class="curio-foot"><p><b>Built ${clock(e.builtAt)}</b> · write-ups: ${e.writeUps}${e.writeUpNote ? ` (${e.writeUpNote})` : ""}</p><p>Links you have opened turn a quieter colour. Your browser keeps that, this page does not.</p></footer>`;

const editionBody = (e: Edition, today: boolean, earlier: Near, later: Near, up: string) => {
  const picks = [...e.picks].sort((a, b) => a.position - b.position);
  const [first, ...rest] = picks;
  const quiet = picks.length === 0;
  const failed = e.failedSources.map((s) => `${s.name} (${s.reason})`).join(", ");
  return h`<header class="cs-page-head today-field"${quiet ? raw(" data-bare") : ""}>
  <div class="today-count"><div class="cs-masthead"><p class="cs-eyebrow">${dateWords(e.date)}${mixOf(picks) ? ` · ${mixOf(picks)}` : ""}</p><h1 class="cs-greeting">${quiet ? (today ? "Today" : "Quiet day") : (e.day?.headline ?? countTitle(picks, today))}</h1>${e.day ? h`<p class="curio-throughline">${e.day.throughline}</p>` : ""}</div></div>
  ${first ? lead(first, e.date) : ""}
</header>
<div class="today-list">
  ${rows(rest, e.day, e.date)}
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

const PARTS: [Item["kind"], string][] = [["article", "To read"], ["episode", "To listen"], ["video", "To watch"]];

// Which items are saved is only known in the browser: look/saved.js fills this in.
const SAVED = h`<header class="cs-page-head today-field" data-bare><div class="today-count"><div class="cs-masthead"><p class="cs-eyebrow" id="saved-where">For later</p><h1 class="cs-greeting">Saved</h1></div></div></header>
<div class="today-list">
  ${PARTS.map(([kind, title]) => h`<section data-kind="${kind}" hidden><h2 class="today-part-title">${title}</h2><ol class="today-rows"></ol></section>`)}
  <footer class="today-end" id="saved-none" hidden><h2 class="today-end-title">Nothing saved yet.</h2><p class="today-end-next">Tap the bookmark next to an article, episode or video to keep it for later.</p></footer>
  <footer class="today-end" id="saved-failed" hidden><h2 class="today-end-title">Your list did not load.</h2><p class="today-end-next">Curio did not answer. Reload this page to try again.</p></footer>
</div>
<template id="saved-row"><li class="today-item curio-saved"><div class="curio-saved-text"><h3 class="today-row-title"><a data-at="title" ${OUT}></a></h3><p class="today-meta"><span data-at="source"></span><span data-at="length"></span><a data-at="day">Summary</a></p></div>${saveButton(null)}</li></template>`;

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
  editions.forEach((e, i) => {
    files[`${e.date}/index.html`] = shell({ title: `${dateWords(e.date)} · CurioStack`, depth: 1, current: "", body: editionBody(e, false, near(editions[i + 1]), near(editions[i - 1]), "../") });
  });
  return files;
}
