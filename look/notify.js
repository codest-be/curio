// The button under today's page that turns notifications on for this device. It shows only where that can work:
// on a page from Curio's own server, in a browser that has them. An iPhone has them only for a page on its home screen.
(() => {
  const script = document.querySelector("script[data-push]");
  const api = new URL(script.dataset.push, location.href).href; // whole, because the page's own address changes
  const root = new URL("../", api).href;
  const can = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const inSafari = !can && navigator.standalone === false; // only an iPhone or iPad says this
  let key = null; // unknown until Curio has answered
  let device = null;
  let problem = "";

  const ask = (method, body) => fetch(api, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000) });

  const paint = () => {
    const part = document.getElementById("notify");
    if (!part) return;
    const blocked = can && Notification.permission === "denied";
    const button = document.getElementById("notify-toggle");
    part.hidden = key === null || !(can || inSafari);
    button.hidden = blocked || inSafari;
    button.textContent = device ? "Stop notifications" : "Notify me when a new page is ready";
    document.getElementById("notify-says").textContent = problem
      || (inSafari ? "Want a notification when a new page is ready? Add Curio to your home screen, and open it from there."
        : blocked ? "Notifications from Curio are blocked. You can allow them in the settings of this device or browser."
          : device ? "This device gets a notification when a new page is ready." : "");
  };

  // Curio keeps a device only when a first message got through. 410 says that none ever will, so this browser starts afresh at the next tap.
  const keep = async (subscription) => {
    const answer = await ask("PUT", subscription);
    if (answer.ok) return (device = subscription);
    if (answer.status === 410) await subscription.unsubscribe();
    throw new Error((await answer.text()) || `Curio answered ${answer.status}`);
  };

  const load = async () => {
    if (!/^https?:$/.test(location.protocol)) return;
    const answer = await ask("GET");
    if (!answer.ok) return; // plain files, without Curio's server
    const given = (await answer.json()).key;
    const known = can && (await (await navigator.serviceWorker.getRegistration(root))?.pushManager.getSubscription());
    if (known) await keep(known).catch(() => {}); // Curio may have lost it, for example with its database
    key = given;
  };

  const turnOn = async () => {
    if ((await Notification.requestPermission()) !== "granted") return; // first, because a phone only asks right after a tap
    await navigator.serviceWorker.register(`${root}sw.js`);
    const { pushManager } = await navigator.serviceWorker.ready;
    await keep(await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  };
  const turnOff = async () => {
    const old = device;
    await old.unsubscribe();
    device = null;
    await ask("DELETE", old).catch(() => {}); // if this fails, the next message finds nobody, and Curio forgets the device then
  };

  document.addEventListener("click", async (e) => {
    const button = e.target.closest("#notify-toggle");
    if (!button || button.getAttribute("aria-busy")) return;
    button.setAttribute("aria-busy", "true");
    problem = "";
    await (device ? turnOff() : turnOn()).catch((e) => (problem = `That did not work, so try again in a moment. What went wrong: ${e.message}`));
    button.removeAttribute("aria-busy");
    paint();
  });
  document.addEventListener("curio-page", paint); // player.js has put another page here
  load().catch(() => {}).then(paint);
})();
