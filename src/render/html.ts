class Raw {
  constructor(readonly text: string) {}
}

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export const esc = (text: string) => text.replace(/[&<>"']/g, (c) => entities[c]!);

const part = (value: unknown): string =>
  value instanceof Raw ? value.text : Array.isArray(value) ? value.map(part).join("") : value == null || value === false ? "" : esc(String(value));

// Every interpolation is escaped unless it is itself the result of h`` or raw().
export const h = (strings: TemplateStringsArray, ...values: unknown[]) => new Raw(strings.reduce((out, s, i) => out + s + (i < values.length ? part(values[i]) : ""), ""));

export const raw = (text: string) => new Raw(text);


export const safeHref = (url: string) => (/^https?:\/\/[^\s]+$/i.test(url.trim()) ? url.trim() : "");

export const plain = (html: string, max: number) => {
  const clean = html.replace(/<[^>]*>/g, " ").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max * 0.6))}…`;
};
