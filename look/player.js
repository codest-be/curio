// The player at the foot of every page. It goes on playing while you move through Curio, because only the page above it changes.
// How far an episode was heard is kept on Curio's own server for all devices, else in this browser.
// Titles in it came from feeds: they go in as text, never as markup.
(() => {
  const PLACES = "curio-progress";
  const LAST = "curio-player";
  const RATE = "curio-rate";
  const EVERY_MS = 15_000;
  const $ = (id) => document.getElementById(id);
  const script = document.querySelector("script[data-progress]");
  const api = new URL(script.dataset.progress, location.href).href; // whole, because the page's own address changes
  const root = new URL("../", api).href;
  const bar = $("player");
  const audio = bar.querySelector("audio");
  let now = null; // the episode in the bar: { id, title, source, sound, minutes }
  let places = {};
  let shared = null; // unknown until the places have loaded once

  const stored = (key, otherwise) => {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? otherwise;
    } catch {
      return otherwise;
    }
  };
  const store = (key, value) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  };

  const load = async () => {
    const answer = location.protocol === "file:" ? null : await fetch(api, { signal: AbortSignal.timeout(10_000) });
    if (answer && !answer.ok && answer.status !== 404) throw new Error(`status ${answer.status}`);
    places = answer?.ok ? await answer.json() : stored(PLACES, {});
    shared = !!answer?.ok;
  };

  const clock = (s) => [Math.floor(s / 3600), Math.floor(s / 60) % 60, Math.floor(s) % 60].map((n) => String(n).padStart(2, "0")).join(":").replace(/^00:/, "");
  const left = (place, minutes) => (!place ? "" : place.done ? "Finished" : !place.seconds ? "" : minutes ? `${Math.max(1, Math.round(minutes - place.seconds / 60))} min left` : "Started");

  let resumeAt = null; // set as soon as the recording's length is known
  let keptAt = null;
  let dragging = false;
  const position = () => resumeAt ?? audio.currentTime;
  const duration = () => (audio.duration > 0 && audio.duration < Infinity ? audio.duration : (now?.minutes ?? 0) * 60);

  const paintTime = () => {
    const at = dragging ? Number($("player-at").value) : position();
    const all = Math.max(duration(), at, 1);
    $("player-at").max = String(Math.floor(all));
    if (!dragging) $("player-at").value = String(Math.floor(at));
    $("player-at").setAttribute("aria-valuetext", `${clock(at)} of ${clock(all)}`);
    $("player-now").textContent = clock(at);
    $("player-all").textContent = clock(all);
    bar.style.setProperty("--played", String(at / all));
  };
  const paint = () => {
    for (const mark of document.querySelectorAll("[data-heard]")) mark.textContent = left(places[mark.dataset.heard], Number(mark.dataset.minutes));
    const playing = now !== null && !audio.paused;
    for (const button of document.querySelectorAll("button[data-play]")) button.toggleAttribute("data-playing", playing && JSON.parse(button.dataset.play).id === now.id);
    $("player-toggle").toggleAttribute("data-playing", playing);
    $("player-toggle").setAttribute("aria-label", playing ? "Pause" : "Play");
    if (!now) return;
    bar.toggleAttribute("data-own", location.href.split("#")[0] === $("player-link").href); // on its own page a phone has room for everything
    paintTime();
  };
  const say = (text) => ($("player-place").textContent = text || (now?.source ?? ""));

  const goTo = (seconds) => {
    resumeAt = seconds;
    if (audio.readyState < 1) return;
    audio.currentTime = seconds;
    resumeAt = null;
  };

  const showPlace = () => {
    if (!now || (!audio.paused && audio.currentTime > 10)) return; // playing on already: that is the place now
    const place = places[now.id];
    if (place?.done) return audio.hasAttribute("src") ? say("You finished this one.") : close(); // heard to the end on another device
    keptAt = place?.seconds ?? null;
    if (!place?.seconds) return;
    goTo(place.seconds);
    say(`Continues at ${clock(place.seconds)}, ${shared ? "on all your devices" : "in this browser"}.`);
  };

  // One thing at a time, so a slow answer cannot undo a later place.
  let turn = Promise.resolve();
  const refresh = () => {
    turn = turn.then(load).then(showPlace).catch(() => say("Curio did not answer, so your place may not be right.")).then(paint);
  };

  const send = async (id, at) => {
    if (shared === null) await load();
    places[id] = at === "done" ? { seconds: 0, done: true } : { seconds: at, done: false };
    if (!shared) return store(PLACES, { ...stored(PLACES, {}), [id]: places[id] });
    const answer = await fetch(`${api}/${encodeURIComponent(id)}/${at}`, { method: "PUT", keepalive: true, signal: AbortSignal.timeout(10_000) }); // keepalive: the page may be closing
    if (!answer.ok) throw new Error(`status ${answer.status}`);
  };
  const keep = (at) => {
    if (!now || at === keptAt || resumeAt !== null) return;
    const { id } = now;
    keptAt = at;
    const kept = () => {
      if (now?.id === id) say(at === "done" ? "You finished this one." : "");
      paint();
    };
    const lost = () => {
      if (now?.id !== id) return;
      if (keptAt === at) keptAt = null;
      say("Curio did not answer, so your place is not kept.");
    };
    turn = turn.then(() => send(id, at)).then(kept, lost);
  };
  const keepNow = () => {
    if (audio.currentTime >= 1 && !audio.ended) keep(Math.floor(audio.currentTime));
    keepVideo();
  };

  const hold = (episode) => {
    now = episode;
    resumeAt = keptAt = null;
    $("player-title").textContent = now.title;
    $("player-link").href = now.page || new URL(`item/${encodeURIComponent(now.id)}.html`, root).href; // one that was left out has no page here
    bar.hidden = false;
    document.body.toggleAttribute("data-player", true);
    say("");
  };
  function close() {
    keepNow();
    audio.pause();
    now = null;
    audio.removeAttribute("src");
    audio.load();
    bar.hidden = true;
    document.body.toggleAttribute("data-player", false);
    store(LAST, null);
    paint();
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = null;
      for (const name of ["play", "pause", "seekbackward", "seekforward", "seekto"]) navigator.mediaSession.setActionHandler(name, null);
    }
  }
  const toggle = (episode) => {
    if (now?.id === episode.id && !audio.paused) return audio.pause();
    if (now?.id !== episode.id) {
      keepNow();
      hold(episode);
      audio.removeAttribute("src");
    }
    if (!audio.hasAttribute("src") || audio.error) {
      const from = resumeAt ?? places[now.id]?.seconds ?? 0;
      audio.setAttribute("src", now.sound);
      setRate(Number($("player-rate").value));
      goTo(from);
      store(LAST, now);
      tellPhone();
    }
    audio.play().catch(() => {}); // the "error" event says what went wrong
    paint();
  };

  const setRate = (rate) => {
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
  };
  const skip = (seconds) => {
    const to = Math.max(0, position() + seconds);
    goTo(duration() ? Math.min(to, duration()) : to);
    paint();
  };

  // The lock screen, and the buttons of a headset.
  const tellPhone = () => {
    if (!("mediaSession" in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({ title: now.title, artist: now.source, artwork: [{ src: new URL("assets/apple-touch-icon.png", root).href, sizes: "180x180", type: "image/png" }] });
    const actions = { play: () => audio.paused && toggle(now), pause: () => audio.pause(), seekbackward: () => skip(-10), seekforward: () => skip(10), // the iPhone shows 10 there, whatever a page does
      seekto: (e) => (goTo(e.seekTime), paint()) };
    for (const [name, act] of Object.entries(actions)) navigator.mediaSession.setActionHandler(name, act);
  };

  const rate = $("player-rate");
  rate.value = String(stored(RATE, 1));
  if (!rate.value) rate.value = "1";
  rate.addEventListener("change", () => {
    setRate(Number(rate.value));
    store(RATE, Number(rate.value));
  });
  $("player-toggle").addEventListener("click", () => now && toggle(now));
  $("player-close").addEventListener("click", () => {
    close();
    $("page").focus({ preventScroll: true });
  });
  for (const button of bar.querySelectorAll("button[data-skip]")) button.addEventListener("click", () => skip(Number(button.dataset.skip)));
  $("player-at").addEventListener("input", () => {
    dragging = true;
    paintTime();
  });
  $("player-at").addEventListener("change", () => {
    dragging = false;
    goTo(Number($("player-at").value));
    paint();
  });

  audio.addEventListener("loadedmetadata", () => {
    if (resumeAt !== null) goTo(resumeAt);
    paint();
  });
  audio.addEventListener("timeupdate", () => now && paintTime());
  audio.addEventListener("play", () => {
    stopVideo();
    say("");
    paint();
  });
  audio.addEventListener("pause", () => {
    keepNow();
    paint();
  });
  audio.addEventListener("seeked", () => audio.paused && keepNow());
  audio.addEventListener("ended", () => keep("done"));
  audio.addEventListener("error", () => {
    if (now) say("The recording did not load. Try it on the publisher’s site.");
    paint();
  });
  setInterval(() => (audio.paused ? keepVideo() : keepNow()), EVERY_MS);

  // YouTube is asked for nothing until the tap. It refuses to play for a page that does not say where it is.
  // A frame that is moved in the page starts over, so it stays in #video: laid over its button while that is in view, floating when not.
  const float = $("video");
  const YOUTUBE = "https://www.youtube-nocookie.com";
  const END_TITLES = 30;
  let video = null; // the one that is open: { id, tube, at, kept, length }
  const quiet = () => audio.paused && !video;
  const placeVideo = () => {
    let spot = null;
    for (const button of document.querySelectorAll("button[data-video]")) {
      button.disabled = button.dataset.video === video?.tube;
      if (button.disabled) spot = button.getBoundingClientRect();
    }
    const middle = spot && spot.top + spot.height / 2;
    const docked = spot !== null && middle >= 0 && middle <= innerHeight;
    float.toggleAttribute("data-docked", docked);
    const px = (n) => (docked ? `${n}px` : "");
    Object.assign(float.style, { top: px(spot?.top + down()), left: px(spot?.left), width: px(spot?.width), height: px(spot?.height) });
  };
  function keepVideo() {
    if (!video?.at || video.at === video.kept) return;
    const mine = video;
    const at = (mine.kept = mine.at);
    turn = turn.then(() => send(mine.id, at)).then(() => "", () => ((mine.kept = null), "Curio did not answer, so your place is not kept.")).then((problem) => {
      if (video === mine) $("video-says").textContent = problem;
      paint();
    });
  }
  // YouTube's frame tells how far it is to a page that says it is listening.
  addEventListener("message", (e) => {
    if (!video || e.origin !== YOUTUBE || e.source !== float.querySelector("iframe").contentWindow) return;
    let info;
    try {
      ({ info } = JSON.parse(e.data));
    } catch {}
    if (info?.duration > 0) video.length = info.duration;
    if (info?.currentTime >= 1) video.at = info.currentTime > video.length - END_TITLES ? "done" : Math.floor(info.currentTime);
    if (info?.playerState === 0 || info?.playerState === 2) keepVideo(); // it ended, or was paused
  });
  const stopVideo = () => {
    keepVideo();
    video = null;
    float.querySelector("iframe")?.remove();
    float.hidden = true;
    placeVideo();
  };
  const watch = (button) => {
    const frame = document.createElement("iframe");
    frame.src = `${YOUTUBE}/embed/${encodeURIComponent(button.dataset.video)}?autoplay=1&playsinline=1&enablejsapi=1&start=${places[button.dataset.item]?.seconds ?? 0}`;
    frame.addEventListener("load", () => frame.contentWindow.postMessage('{"event":"listening"}', YOUTUBE));
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    frame.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
    frame.title = button.getAttribute("aria-label");
    frame.className = "curio-video";
    audio.pause();
    stopVideo();
    video = { id: button.dataset.item, tube: button.dataset.video };
    $("video-title").textContent = document.querySelector("main h1").textContent;
    $("video-link").href = location.href.split("#")[0];
    $("video-says").textContent = "";
    float.append(frame);
    float.hidden = false;
    placeVideo();
    frame.focus();
  };
  $("video-close").addEventListener("click", () => {
    stopVideo();
    $("page").focus({ preventScroll: true });
  });
  addEventListener("resize", placeVideo);

  // Offered on the way up, so it is not in the way while reading.
  const down = () => document.documentElement.scrollTop;
  let before = 0;
  addEventListener("scroll", () => {
    if (video) placeVideo();
    if (Math.abs(down() - before) < 4) return;
    $("top").toggleAttribute("data-shown", down() < before && down() > innerHeight / 2);
    before = down();
  }, { passive: true });
  $("top").addEventListener("click", () => {
    scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    $("page").focus({ preventScroll: true });
  });

  // From page to page: fetch the next one and put it above the bar. Anything unusual is left to the browser.
  const PARTS = ["header.cs-bar", "aside.curio-stale", "main"];
  const seen = new Map(); // the pages of this visit as they were left, so Back finds the same rows open
  const count = () => `${Date.now()}-${seen.size}`;
  let here = count();
  let path = location.pathname;
  let asked = 0;

  const fetchPage = async (url) => {
    const answer = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!answer.ok) throw new Error(`status ${answer.status}`);
    const page = new DOMParser().parseFromString(await answer.text(), "text/html");
    const parts = PARTS.map((part) => page.querySelector(part));
    if (parts.includes(null)) throw new Error("not one of Curio's pages");
    const newLook = page.documentElement.dataset.look !== document.documentElement.dataset.look; // Curio was updated since this page was opened
    return { parts, title: page.title, built: page.body.dataset.built, check: page.querySelector("script:not([src])")?.textContent, newLook, top: 0 };
  };
  const swap = (page) => {
    seen.set(here, { parts: PARTS.map((part) => document.querySelector(part)), title: document.title, built: document.body.dataset.built, top: down() });
    return () => {
      PARTS.forEach((part, i) => document.querySelector(part).replaceWith(page.parts[i]));
      document.title = page.title;
      if (page.built) document.body.dataset.built = page.built;
      else delete document.body.dataset.built;
      if (page.check) document.body.append(Object.assign(document.createElement("script"), { textContent: page.check })); // it says when the page is out of date
      path = location.pathname;
      scrollTo({ top: page.top, behavior: "instant" });
      before = down(); // a place that is restored is not a scroll up
      $("top").removeAttribute("data-shown");
      if (!document.activeElement || document.activeElement === document.body) $("page").focus({ preventScroll: true });
      paint();
      $("video-says").textContent = "";
      placeVideo();
      document.dispatchEvent(new Event("curio-page")); // saved.js fills in what is saved
    };
  };
  const open = async (url) => {
    const mine = ++asked;
    const page = await fetchPage(url).catch(() => null);
    if (mine !== asked) return;
    if (!page || (page.newLook && quiet())) {
      if (page || quiet()) return location.assign(url);
      const sorry = "That page did not open. Try again."; // going there anyway would stop the sound
      return video ? void ($("video-says").textContent = sorry) : say(sorry);
    }
    const show = swap(page);
    history.scrollRestoration = "manual";
    history.replaceState({ curio: here }, "");
    here = count();
    history.pushState({ curio: here }, "", url);
    show();
  };

  // A phone keeps the app open overnight, so a day's page that comes back in view asks whether there is a newer one.
  const renew = async () => {
    if (!document.body.dataset.built || !/^https?:$/.test(location.protocol)) return;
    const mine = asked;
    const at = here;
    const page = await fetchPage(location.href).catch(() => null);
    if (!page || mine !== asked || at !== here || page.built === document.body.dataset.built) return;
    if (page.newLook && quiet()) return location.reload();
    swap(page)();
  };

  const go = (url, toTop = true) => {
    if (url !== location.href) return open(url);
    if (toTop) scrollTo({ top: 0, behavior: "instant" }); // the browser would not add a place to go back to
    renew();
  };

  document.addEventListener("click", (e) => {
    const button = e.target.closest("button[data-play], button[data-video]");
    if (button) return button.dataset.play ? toggle(JSON.parse(button.dataset.play)) : watch(button);
    const link = e.target.closest("a[href]");
    if (!link || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || link.target || !/^https?:$/.test(location.protocol)) return;
    const url = new URL(link.getAttribute("href"), location.href);
    const episode = link.dataset.listen && JSON.parse(link.dataset.listen);
    if (episode?.page) return e.preventDefault(), toggle(episode);
    if (!url.href.startsWith(root) || url.hash) return;
    e.preventDefault();
    if (episode && (now?.id !== episode.id || audio.paused)) toggle(episode);
    go(url.href, !episode);
  });
  navigator.serviceWorker?.addEventListener("message", () => go(`${root}index.html`)); // a tap on the notification of a new page
  addEventListener("popstate", async () => {
    if (location.pathname === path) return; // only the place on this page changed
    const mine = ++asked;
    const to = history.state?.curio;
    const page = seen.get(to) ?? (await fetchPage(location.href).catch(() => null));
    if (mine !== asked) return;
    if (!page) return location.reload();
    const show = swap(page);
    here = to ?? count();
    show();
  });

  document.addEventListener("curio-rows", paint); // saved.js has filled the Saved page
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return keepNow();
    refresh();
    renew();
  });
  addEventListener("pagehide", () => {
    keepNow();
    history.scrollRestoration = "auto"; // so that coming back from an article finds the same place
  });
  addEventListener("pageshow", (e) => e.persisted && (refresh(), renew()));

  const last = stored(LAST, null);
  if (/^https:/.test(last?.sound) && last.id) hold(last);
  refresh();
})();
