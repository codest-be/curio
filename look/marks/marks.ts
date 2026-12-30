export interface Drawing {
  name: string;
  words: readonly string[];
  svg: string;
}

type Ink = "red" | "sulphur" | "soot" | "pink" | "sky" | "paper" | "sea";
export type Inks = readonly [ground: Ink, body: Ink, second: Ink];

export const INK_SETS: readonly Inks[] = [
  ["paper", "soot", "red"],
  ["paper", "soot", "sulphur"],
  ["paper", "soot", "pink"],
  ["paper", "soot", "sky"],
  ["paper", "red", "soot"],
  ["soot", "pink", "paper"],
  ["soot", "sulphur", "paper"],
  ["soot", "sky", "paper"],
  ["soot", "pink", "sulphur"],
  ["soot", "paper", "sky"],
  ["red", "soot", "sulphur"],
  ["red", "paper", "soot"],
  ["red", "paper", "sulphur"],
  ["sky", "soot", "red"],
  ["sky", "soot", "paper"],
  ["sky", "soot", "sulphur"],
  ["sulphur", "soot", "red"],
  ["sulphur", "soot", "paper"],
  ["pink", "soot", "red"],
  ["pink", "soot", "paper"],
  ["sea", "paper", "sulphur"],
  ["sea", "sulphur", "paper"],
  ["sea", "paper", "pink"],
];

export const shortName = (name: string) => name.split(/(?<=\S)(?:\s+(?:by|with)\s|\s+[|–—·-]\s|[:,]\s)/i)[0]!.trim();

const keyOf = (name: string) => shortName(name).toLowerCase().replace(/^the\s+/, "");

const hash = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
};

export const inksOf = (name: string): Inks => INK_SETS[hash(`${keyOf(name)} inks`) % INK_SETS.length]!;

export const markOf = (name: string, drawings: readonly Drawing[]) => {
  const key = keyOf(name);
  const words = new Set(key.split(/[^\p{L}\p{N}]+/u));
  const called = drawings.filter((drawing) => drawing.words.some((word) => words.has(word)));
  const pool = called.length > 0 ? called : drawings;
  const weights = pool.map((drawing) => hash(`${key} ${drawing.name}`));
  return { drawing: pool[weights.indexOf(Math.max(...weights))]!, inks: inksOf(name) };
};
