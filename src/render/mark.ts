import { drawings } from "../../look/marks/drawings";
import { inksOf, markOf, shortName } from "../../look/marks/marks";
import { esc } from "./html";

const LETTER = 0.48;

const linesOf = (name: string) => {
  const words = name.split(/\s+/).slice(0, 8); // the splits below are cubic in the word count
  const cuts: string[][] = [[words.join(" ")]];
  for (let i = 1; i < words.length; i++) {
    cuts.push([words.slice(0, i).join(" "), words.slice(i).join(" ")]);
    for (let j = i + 1; j < words.length; j++) cuts.push([words.slice(0, i).join(" "), words.slice(i, j).join(" "), words.slice(j).join(" ")]);
  }
  const sized = cuts.map((lines) => ({ lines, size: Math.min(24, 35 / lines.length / 0.86, 80 / (Math.max(...lines.map((line) => line.length)) * LETTER)) }));
  return sized.reduce((best, next) => (next.size > best.size ? next : best));
};

const frame = (name: string, viewBox: string, inner: (paper: boolean) => string) => {
  const inks = inksOf(name);
  const [f, a, b] = inks.map((ink) => `var(--mark-${ink})`);
  return `<svg class="cs-mark" viewBox="${viewBox}" data-inks="${inks.join(" ")}" style="--f:${f};--a:${a};--b:${b}" aria-hidden="true" focusable="false">${inner(inks[0] === "paper")}</svg>`;
};

const drawn = (name: string, x: number, y: number, scale: number) =>
  `<g transform="translate(${x} ${y}) scale(${scale})">${markOf(name, drawings).drawing.svg}</g>`;

// The drawing svg comes from our own source file, never from feeds; only the name is untrusted, so it is escaped.
export const sourceMark = (name: string, label = false) =>
  frame(name, label ? "0 0 100 140" : "0 0 100 100", (paper) => {
    const tall = label ? 140 : 100;
    const { lines, size } = linesOf(shortName(name).toUpperCase());
    return (
      `<rect class="cs-mark-paper" width="100" height="${tall}"/><rect class="f" x="6" y="6" width="88" height="88"/>${drawn(name, 50, 50, label ? 1.24 : 1.2)}` +
      (label
        ? `<rect class="a" x="6" y="94" width="88" height="40"/>` +
          lines.map((line, i) => `<text class="cs-mark-name f" x="50" y="${(114 + size * (0.36 + 0.86 * (i - (lines.length - 1) / 2))).toFixed(2)}" text-anchor="middle" font-size="${size.toFixed(2)}">${esc(line)}</text>`).join("")
        : "") +
      (paper ? `<rect class="sa" x="7" y="7" width="86" height="${label ? 126 : 86}" stroke-width="3"/>` : "")
    );
  });

export const sourcePlate = (name: string) =>
  frame(name, "0 0 320 180", () => `<rect class="f" width="320" height="180"/>${drawn(name, 160, 90, 1.9)}`).replace("<svg ", `<svg preserveAspectRatio="xMidYMid slice" `);
