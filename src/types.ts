export type Source = { url: string; label: string | null; allowPrivate: boolean };

export type Item = {
  id: string;
  url: string;
  sourceUrl: string;
  sourceName: string;
  title: string;
  teaser: string;
  text: string;
  kind: "article" | "episode" | "video";
  minutes: number | null;
  transcriptUrl?: string | null;
  audioUrl?: string | null;
  transcript?: string | null;
  /** Why listening gave nothing usable; it is not tried again. */
  unheard?: string | null;
  publishedAt: string | null;
  firstSeenAt: string;
};

export type Rule = { line: number; raw: string } & (
  | { kind: "want" | "mute"; words: string }
  | { kind: "mute source"; source: string }
);

export type Rules = { cap: number; rules: Rule[] };

export type Verdict = {
  item: Item;
  score: number;
  rule: Rule | null;
  outcome: "picked" | "muted" | "over the cap" | "enough from this source" | "saved by you";
};

export type WriteUp = { itemId: string; inShort: string; takeaways: string[] };

/** The summary of the day. The first pick leads the page and is in no group. */
export type Day = { headline: string; throughline: string; groups: { label: string; takes: { id: string; take: string }[] }[] };

export type WriteUpState = "ok" | "teasers only" | "pending";

export type Pick = { item: Item; position: number; why: string; writeUp: WriteUp | null };

export type Edition = {
  date: string;
  builtAt: string;
  picks: Pick[];
  leftOut: number;
  missed: Item[];
  day: Day | null;
  writeUps: WriteUpState;
  writeUpNote: string | null;
  failedSources: { name: string; reason: string }[];
  busySources: string[];
};

/** How the last `curio up` ended, for the page and doctor. */
export type LastRun = { at: string; ok: boolean; reason: string };

export type FetchReport = {
  fetched: number;
  unchanged: number;
  newItems: number;
  failed: { name: string; url: string; reason: string }[];
  skipped: { url: string; reason: string }[];
};

export class UserError extends Error {
  constructor(message: string, readonly hint?: string) {
    super(message);
  }
}
