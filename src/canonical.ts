import { createHash } from "node:crypto";

const TRACKING = /^(utm_|mc_)|^(fbclid|gclid)$/i;

export function canonicalUrl(url: string): string {
  const u = new URL(url.trim());
  u.protocol = "https:";
  u.hash = "";
  u.hostname = u.hostname.replace(/^www\./, "");
  const kept = [...u.searchParams].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  u.search = "";
  for (const [k, v] of kept) u.searchParams.append(k, v);
  return u.origin + u.pathname.replace(/\/+$/, "") + u.search;
}

export function itemId(url: string): string {
  return createHash("sha256").update(canonicalUrl(url)).digest("hex");
}
