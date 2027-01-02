// The saved list. Curio's own server keeps it for all devices; a page opened from disk, or served as plain files, keeps it in this browser.
// Titles and links in it came from feeds: they go in as text, never as markup.
(() => {
  const KEY = "curio-saved";
  const api = new URL(document.querySelector("script[data-api]").dataset.api, location.href).href; // whole, because the page's own address changes
  let list = [];
  let shared = null; // unknown until the list has loaded once
  let played; // for the History page; null when it did not load

  const ask = (path, method) => fetch(api + path, { method, signal: AbortSignal.timeout(10_000) });
  const inBrowser = () => {
    try {
      const stored = JSON.parse(localStorage.getItem(KEY));
      return Array.isArray(stored) ? stored : [];
    } catch {
      return [];
    }
  };

  const load = async () => {
    const answer = location.protocol === "file:" ? null : await ask("", "GET");
    if (answer && !answer.ok && answer.status !== 404) throw new Error(`status ${answer.status}`);
    const got = answer?.ok ? await answer.json() : inBrowser();
    if (!Array.isArray(got)) throw new Error("the list is not a list");
    list = got;
    shared = !!answer?.ok;
    if (!document.getElementById("history")) return;
    const past = shared && (await fetch(new URL("history", api), { signal: AbortSignal.timeout(10_000) }).catch(() => null));
    played = !shared ? [] : past?.ok ? await past.json() : null;
  };

  const change = async (item, on) => {
    if (shared === null) await load();
    if (shared) {
      const answer = await ask(`/${encodeURIComponent(item.id)}`, on ? "PUT" : "DELETE");
      if (!answer.ok) throw new Error(`status ${answer.status}`);
    } else list = inBrowser();
    const rest = list.filter((s) => s.id !== item.id);
    const next = on ? [item, ...rest] : rest;
    if (!shared) localStorage.setItem(KEY, JSON.stringify(next));
    list = next;
  };

  const paint = () => {
    const ids = new Set(list.map((s) => s.id));
    for (const b of document.querySelectorAll("button[data-save]")) b.setAttribute("aria-pressed", String(ids.has(JSON.parse(b.dataset.save).id)));
  };

  const fill = () => {
    const row = document.getElementById("saved-row");
    if (!row) return;
    const past = document.getElementById("history") !== null;
    const shown = past ? played : shared === null ? null : list;
    if (shown === undefined) return;
    const items = (shown ?? []).filter((s) => /^https?:\/\//i.test(s.url));
    for (const part of document.querySelectorAll("[data-kind]")) {
      const rows = items.filter((s) => (past && !s.done ? "unfinished" : s.kind) === part.dataset.kind).map((s) => {
        const li = row.content.cloneNode(true);
        const at = (name) => li.querySelector(`[data-at="${name}"]`);
        at("title").textContent = s.title;
        at("title").href = s.date && s.kind !== "article" ? `../item/${encodeURIComponent(s.id)}.html` : s.url;
        if (s.kind === "article") at("title").target = "_blank";
        if (s.listen) at("title").dataset.listen = JSON.stringify(s.listen);
        at("source").textContent = s.source;
        at("length").textContent = s.minutes ? `${s.minutes} min` : "";
        at("heard").dataset.heard = s.id;
        at("heard").dataset.minutes = s.minutes ?? "";
        if (s.date) at("day").href = `../${encodeURIComponent(s.date)}/index.html`;
        else at("day").remove();
        const button = li.querySelector("button");
        button.dataset.save = JSON.stringify(s);
        button.setAttribute("aria-label", `Save for later: ${s.title}`);
        return li;
      });
      part.querySelector("ol").replaceChildren(...rows);
      part.hidden = !rows.length;
    }
    document.dispatchEvent(new Event("curio-rows")); // player.js says how far each was heard
    document.getElementById("saved-none").hidden = shown === null || items.length > 0;
    document.getElementById("saved-failed").hidden = shown !== null;
    if (shared !== null && !past) document.getElementById("saved-where").textContent = shared ? "For later, on all your devices" : "For later, in this browser";
  };

  // One thing at a time, so a slow answer cannot undo a later tap.
  let turn = Promise.resolve();
  const refresh = () => {
    turn = turn.then(load).catch(() => {}).then(() => {
      fill();
      paint();
    });
  };

  document.addEventListener("click", (e) => {
    const button = e.target.closest("button[data-save]");
    if (!button) return;
    e.preventDefault(); // it sits in a row that opens when clicked
    const on = button.getAttribute("aria-pressed") !== "true";
    const slow = setTimeout(() => button.setAttribute("aria-busy", "true"), 300);
    turn = turn.then(() => change(JSON.parse(button.dataset.save), on)).then(() => "", () => "That did not work, so your list may not have changed. Check that this page can still reach Curio, then try again.").then((problem) => {
      clearTimeout(slow);
      button.removeAttribute("aria-busy");
      paint(); // on the Saved page the row stays until the next visit, so a slip can be undone
      if (problem) alert(problem);
    });
  });

  document.addEventListener("curio-page", () => { // player.js has put another page here
    fill();
    paint();
    refresh();
  });
  // Another device or tab may have changed the list meanwhile.
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && refresh());
  addEventListener("pageshow", (e) => e.persisted && refresh());
  addEventListener("storage", refresh);
  refresh();
})();
