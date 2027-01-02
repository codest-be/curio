import components from "../../look/components.css" with { type: "text" };
import pages from "../../look/pages.css" with { type: "text" };
import savedJs from "../../look/saved.js" with { type: "text" };
import playerJs from "../../look/player.js" with { type: "text" };
import notifyJs from "../../look/notify.js" with { type: "text" };
import swJs from "../../look/sw.js" with { type: "text" };
import tokens from "../../look/tokens.css" with { type: "text" };
import icon from "../../look/apple-touch-icon.png" with { type: "file" };
import hanken from "../../look/fonts/hanken-grotesk-latin.woff2" with { type: "file" };
import londrina from "../../look/fonts/londrina-solid-latin.woff2" with { type: "file" };
import piazzollaItalic from "../../look/fonts/piazzolla-latin-italic.woff2" with { type: "file" };
import piazzolla from "../../look/fonts/piazzolla-latin.woff2" with { type: "file" };

// The app switches theme with data-theme; a static page follows the browser unless data-theme says otherwise.
const dark = /:root\[data-theme="dark"\]\s*\{([^}]*)\}/.exec(tokens)?.[1] ?? "";

const all = `${tokens}\n@media (prefers-color-scheme: dark) { :root:not([data-theme]) {${dark}} }\n${components}\n${pages}`;

/** Goes inside every page, so a page can never arrive without it. Only the fonts are files. */
export const css = (root: string) => all.replaceAll("./fonts/", `${root}assets/fonts/`);

/** Changes with every change of the look or the scripts, so an open page knows it is of an older Curio. */
export const look = Bun.hash(all + savedJs + playerJs + notifyJs).toString(36);

export const script: string = savedJs;
export const player: string = playerJs;
export const notify: string = notifyJs;
export const worker: string = swJs;

/** For the home screen of an iPhone, which takes no SVG. The same owl as the favicon. */
export const touchIcon: string = icon;

/** The home screen icon opens today, whichever page it was added from. */
export const manifest = JSON.stringify({ name: "Curio", start_url: "../index.html", scope: "../", display: "standalone", icons: [{ src: "apple-touch-icon.png", sizes: "180x180", type: "image/png" }] });

export const fonts: Record<string, string> = {
  "piazzolla-latin.woff2": piazzolla,
  "piazzolla-latin-italic.woff2": piazzollaItalic,
  "hanken-grotesk-latin.woff2": hanken,
  "londrina-solid-latin.woff2": londrina,
};
