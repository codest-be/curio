# Notifications

## Sub-features
The button at the foot of today's page; the first message; one message a day to each device; a tap that opens today; turning it off.

## How to get to it (user POV)
On a phone, open Curio from the home screen, scroll to the foot of today's page and tap "Notify me when a new page is ready".

## Driving it
`curio serve 8097 --dir "$RUN/reading"`, and open `http://localhost:8097` in an installed Chrome: localhost counts as safe, another plain http address does not.
1. Tap the button and allow it. "Notifications are on" comes within seconds, and the button says "Stop notifications". In a new browser profile the first time can take half a minute.
2. The device knows of today already, so pretend it does not: `update devices set told = null` in the database. Run `curio up`: the day's headline comes. Run it again: nothing.
3. Play an episode, go to Saved, and tap the notification: today opens in the same window and the sound goes on. Close the window and tap one: a new window opens on today.
4. Tap "Stop notifications": the table `devices` is empty.
5. On an iPhone in Safari, not from the home screen: a line says to add Curio to the home screen, and there is no button.

## Gotchas
Playwright's own Chromium has no push service, so asking fails there.
