// The part of Curio that a phone wakes up when a message comes. It shows the message, and a tap on it opens today.
// It keeps no pages: those always come from Curio itself.
self.addEventListener("push", (e) => {
  const { title, body, tag } = e.data.json();
  e.waitUntil(self.registration.showNotification(title, { body, tag, icon: "assets/apple-touch-icon.png" }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const today = async () => {
    const { scope } = self.registration;
    const open = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).find((c) => c.url.startsWith(scope));
    if (!open) return self.clients.openWindow(`${scope}index.html`);
    open.postMessage("today"); // player.js goes there itself, so what plays goes on
    return open.focus();
  };
  e.waitUntil(today());
});
