# Saved for later

## Sub-features
The bookmark on the lead and on every row; the Saved page with its three parts; taking an item off; one list for all devices; a list of its own for a page opened from disk.

## How to get to it (user POV)
Tap a bookmark on today's page, then open Saved in the bar.

## Driving it with two browsers
`curio serve 8097 --dir "$RUN/reading"`, and open it in two separate browsers (the phone at 390 wide, the laptop at 1280).
1. Phone: tap the bookmark of an article and of an episode, once by touch and once with Enter. Each fills, and its row does not open. Tapping the title still opens the row.
2. Laptop: look at the tab again without a reload. The same bookmarks are filled, and Saved says "on all your devices", with To read and To listen, newest first.
3. Laptop: take one off. It fades but stays. Open Saved on the phone: it is gone.
4. Tap while `curio up --fresh` runs: no tap fails, and `up` ends with exit 0.
5. Stop the server and tap: a message, and the bookmark stays as it was. Start it again: the same page works.
6. Open `site/index.html` from disk: Saved says "in this browser" and has its own list.
7. Look at it light and dark.

## Gotchas
`curl -X PUT http://127.0.0.1:8097/api/saved/<id>` saves too: the id is in `select id from items`. A 404 on `GET /api/saved` means an old `curio serve` is still running.
