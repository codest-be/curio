// Plays an episode or video, and keeps how far an episode was heard: on Curio's own server for all devices, else in this browser.
(() => {
  const KEY = "curio-progress";
  const RATE = "curio-rate";
  const EVERY_MS = 15_000;
  const api = document.querySelector("script[data-progress]").dataset.progress;
  const audio = document.querySelector("audio[data-id]");
  const id = audio?.dataset.id;
  let places = {};
  let shared = null; // unknown until the places have loaded once

  const stored = (key, otherwise) => {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? otherwise;
    } catch {
      return otherwise;
    }
  };

  const load = async () => {
    const answer = location.protocol === "file:" ? null : await fetch(api, { signal: AbortSignal.timeout(10_000) });
    if (answer && !answer.ok && answer.status !== 404) throw new Error(`status ${answer.status}`);
    places = answer?.ok ? await answer.json() : stored(KEY, {});
    shared = !!answer?.ok;
  };

  const clock = (s) => [Math.floor(s / 3600), Math.floor(s / 60) % 60, Math.floor(s) % 60].map((n) => String(n).padStart(2, "0")).join(":").replace(/^00:/, "");
  const left = (place, minutes) => (!place ? "" : place.done ? "Finished" : !place.seconds ? "" : minutes ? `${Math.max(1, Math.round(minutes - place.seconds / 60))} min left` : "Started");

  const paint = () => {
    for (const mark of document.querySelectorAll("[data-heard]")) mark.textContent = left(places[mark.dataset.heard], Number(mark.dataset.minutes));
  };
  const say = (text) => (document.getElementById("player-place").textContent = text);

  let resumeAt = null; // set as soon as the recording's length is known
  let keptAt = null;

  const goTo = (seconds) => {
    resumeAt = seconds;
    if (audio.readyState < 1) return;
    audio.currentTime = seconds;
    resumeAt = null;
  };

  const showPlace = () => {
    const place = places[id];
    if (!audio.paused && audio.currentTime > 10) return; // playing on already: that is the place now
    if (place?.done) return say("You finished this one.");
    keptAt = place?.seconds ?? null;
    if (place?.seconds) {
      goTo(place.seconds);
      say(`Continues at ${clock(place.seconds)}, ${shared ? "on all your devices" : "in this browser"}.`);
    }
  };

  // One thing at a time, so a slow answer cannot undo a later place.
  let turn = Promise.resolve();
  const refresh = () => {
    turn = turn.then(load).then(() => audio && showPlace()).catch(() => audio && say("Curio did not answer, so your place may not be right.")).then(paint);
  };

  const keep = (at) => {
    if (at === keptAt || resumeAt !== null) return;
    keptAt = at;
    const send = async () => {
      if (shared === null) await load();
      places[id] = at === "done" ? { seconds: 0, done: true } : { seconds: at, done: false };
      if (!shared) return localStorage.setItem(KEY, JSON.stringify({ ...stored(KEY, {}), [id]: places[id] }));
      const answer = await fetch(`${api}/${encodeURIComponent(id)}/${at}`, { method: "PUT", keepalive: true, signal: AbortSignal.timeout(10_000) }); // keepalive: the page may be closing
      if (!answer.ok) throw new Error(`status ${answer.status}`);
    };
    const kept = () => {
      paint();
      say(at === "done" ? "You finished this one." : "");
    };
    const lost = () => {
      if (keptAt === at) keptAt = null;
      say("Curio did not answer, so your place is not kept.");
    };
    turn = turn.then(send).then(kept, lost);
  };
  const keepNow = () => audio.currentTime >= 1 && !audio.ended && keep(Math.floor(audio.currentTime));

  if (audio) {
    const speed = document.getElementById("player-rate");
    const setRate = (rate) => {
      audio.defaultPlaybackRate = rate;
      audio.playbackRate = rate;
    };
    speed.value = String(stored(RATE, 1));
    if (!speed.value) speed.value = "1";
    setRate(Number(speed.value));
    speed.addEventListener("change", () => {
      setRate(Number(speed.value));
      try {
        localStorage.setItem(RATE, speed.value);
      } catch {}
    });

    const skip = (seconds) => {
      const to = Math.max(0, (resumeAt ?? audio.currentTime) + seconds);
      goTo(audio.duration > 0 ? Math.min(to, audio.duration) : to);
    };
    for (const button of document.querySelectorAll("button[data-skip]")) button.addEventListener("click", () => skip(Number(button.dataset.skip)));

    audio.addEventListener("loadedmetadata", () => resumeAt !== null && goTo(resumeAt));
    audio.addEventListener("play", () => say(""));
    audio.addEventListener("pause", keepNow);
    audio.addEventListener("seeked", () => audio.paused && keepNow());
    audio.addEventListener("ended", () => keep("done"));
    audio.addEventListener("error", () => say("The recording did not load. Try it on the publisher’s site."));
    setInterval(() => audio.paused || keepNow(), EVERY_MS);
    addEventListener("pagehide", keepNow);

    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: audio.dataset.title, artist: audio.dataset.source, artwork: [{ src: document.querySelector('link[rel="apple-touch-icon"]').href, sizes: "180x180", type: "image/png" }] });
      navigator.mediaSession.setActionHandler("seekbackward", () => skip(-15));
      navigator.mediaSession.setActionHandler("seekforward", () => skip(15));
    }
  }

  // YouTube is asked for nothing until the tap. It refuses to play for a page that does not say where it is.
  const video = document.querySelector("button[data-video]");
  video?.addEventListener("click", () => {
    const frame = document.createElement("iframe");
    frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(video.dataset.video)}?autoplay=1&playsinline=1`;
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    frame.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
    frame.title = video.getAttribute("aria-label");
    frame.className = "curio-video";
    video.replaceWith(frame);
    frame.focus();
  });

  document.addEventListener("curio-rows", paint); // saved.js has filled the Saved page
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refresh();
    else if (audio) keepNow();
  });
  addEventListener("pageshow", (e) => e.persisted && refresh());
  refresh();
})();
