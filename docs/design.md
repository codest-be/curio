# Curio: design

One command and one Claude skill. Each morning the command fetches your feeds, applies fixed plain-text rules, and builds a static page: at most 12 picks, each with a short write-up and a link to the original. Claude edits your rules, the command applies them, and the only model call is the write-up of the day: its picks and its opening.

## A day
![The daily run from top to bottom: fetch, dedupe, rank, read, freeze, transcripts, write up, build, listen and back up. Feeds, article pages, transcripts and Claude are on the left; the two text files, the database, the site folder and curio serve on the right, next to your phone and laptop.](images/how-curio-works.drawio.png)

The picture opens in [draw.io](https://www.drawio.com) to edit it.

1. **Fetch.** Conditional requests with a User-Agent that names Curio, at most 16 MB a feed. A host that answers 429 or 503 rests for 30 minutes, or longer if it asks, and the page names its feeds as not read. When YouTube's feeds are down, the channel's newest videos are read another way ([listen.md](listen.md#youtube-captions)).
2. **Dedupe.** An item's id is a hash of its canonical address: https, no `www`, no tracking parameters. The same title within 48 hours counts once.
3. **Rank.** The formula, the per-source limit and the number of picks are in [rules.md](rules.md). `src/rank.ts` holds them, and the golden test asserts exact ids.
4. **Read.** A pick whose feed carries just a teaser gets its page fetched.
5. **Freeze.** The first `up` of a day stores the picks, and the 50 nearest misses. A later run only retries missing write-ups, at most three runs a day. `up --fresh` is the only way to pick again.
6. **Transcripts.** For the picks only: an episode or video gets what was said, from its feed or from YouTube.
7. **Write up.** One call to `claude` for all picks, which also writes the opening of the day. If it fails, the page shows the feeds' own teasers and the footer says why.
8. **Build.** Plain string templates into a second folder; then the `site` link moves to it in one step, so a page is never half there.
9. **Listen**, when that is set up ([listen.md](listen.md)). It takes about as long as the episode, so the page is there first. Three hours of sound a day is the most, the shortest episodes first.
10. **Back up** the database, and write down how the run went. A run that fails builds the page again with the reason on it.

## The two files a person owns
`sources.txt` has one feed a line, `rules.txt` one rule a line. Both are parsed strictly: a line that is not valid stops the command with the file, the line number, what it found and what is valid. A person sees every change Claude makes to them as a diff. Everything else in the workspace is made by the command: `.curio`, `.site-a`, `.site-b` and the `site` link. `kept.txt` is a list for the person: `curio keep` adds a line, and nothing reads it to pick.

Settings that belong to the machine, such as a time zone or a key, are in `~/.config/curio/env` with mode 0600, outside the workspace.

## The page
A headline and a few lines on the day, a lead, compact rows that open to a summary and takeaways, what was left out, and an archive. An article has no full text here: you read it on the publisher's site, which opens in a new tab. An episode or video opens on a page of its own. The "Why this?" line is written by code from the rule that fired. A banner says when and why the last run failed. Another appears when the page is older than 26 hours, for when nothing ran at all, so a failure never looks like a quiet day. One small script is for that second banner, `look/saved.js` for the saved list, `look/player.js` for the player, and `look/notify.js` for notifications. While you move between pages, the player's script fetches the next page and changes only what is above the player, so the sound goes on. It also fetches the day again when a page that was left open comes back in view, because a phone keeps the app open overnight. A page opened from disk, or without scripts, uses ordinary links. The styling is inside every page, so a page never arrives without it; only the fonts are files.

**The opening of the day** comes from the same call as the write-ups: a headline, a throughline, and with six picks or more two to four themes with one line for each pick. The rules still choose the picks and the lead; a theme only sets the order below it, and `curio keep 2` counts in that order. A pick that is not sent whole goes along as its title and a few lines, so the opening covers all of them, and it is written again after listening. Every line is checked like a write-up. A pick the model forgets is under "Also worth a look"; without a usable opening the page is one plain list.

**What was left out** is stored at the freeze, so a later change of the rules does not rewrite it: first the items that were over the cap, then those of a source that had enough. Muted items are counted but not listed. An article or video there opens on its own site; an episode plays in the bar, and its name in the bar leads to the publisher.

**Saved** (`/saved/`): a bookmark on every pick keeps it for later, under To read, To listen and To watch. The list is the table `saves` in the database. `curio serve` answers `GET /api/saved`, and `PUT` or `DELETE /api/saved/<id>`: only an id comes in, everything shown comes from `items`, and saying a thing twice changes nothing, so the last tap wins between devices. Those two methods make a browser ask before another website may send them, and the server never agrees. Without that server (a page opened from disk, or plain files: a 404) the list stays in `localStorage`. Any other failure is said, never shown as an empty list or a saved item. An item taken off stays on the page until the next visit, so a slip can be undone.

`curio save <url>` (`src/save.ts`) is the one way in for an article that came through no feed. It stores it as an item, saves it, and adds the blog's feed to `sources.txt` without asking. When the feed lists the article, the item takes the feed's address, so the same post does not arrive twice. Such an item is marked `by_hand` and is never picked: the person has it already. A page that cannot be read (refused, too slow, a check for robots, a login, too short, not HTML) is taken from the blog's feed, and failing that saved as a title and a link. Only an address with nothing there is refused: 404, 410, an unknown host, a refused connection, a private address, a front page. Curio asks under its own name only. A blog counts as followed when a feed in `sources.txt` is on the same site, in the same folder, with the same query, and both have a usual feed file name or both have the same name. When no feed is found, a followed feed of the same site that holds the article is its feed.

**An episode or video** (`/item/<id>.html`) has the summary and what was said. An episode plays in one bar at the foot of every page, and goes on while you read something else. The bar comes back on the next visit, at the place where you stopped. "Back to the top" appears on every long page as soon as you scroll up. The sound comes straight from the publisher; nothing is asked of them before you press play. A video is YouTube's own player, loaded on a tap. It goes on too: away from its place it floats above the bar, with a link back and a way to close it. Its frame never moves in the page's structure, because a browser starts a frame that moves over. One thing plays at a time: an episode closes the video. On that tap YouTube learns the name of the machine that serves the page, because it refuses to play without it. YouTube's frame tells the page how far it is, and the last 30 seconds count as the end. How far an episode or video was played is in the table `progress`, and works like the saved list: `GET /api/progress`, and `PUT /api/progress/<id>/<seconds>` or `/done`. The last place wins between devices.

**History** (`/history/`) is the same table, newest first: what is not finished, what was listened to, what was watched. `GET /api/history` answers it, and `look/saved.js` fills it in like the saved list. Articles are not in it, because they open on their own site. A page without Curio's server has no history.

Show notes are not what was said. An episode or video without a transcript shows them under that name, and gets no summary.

**Notifications** are Web Push, in `src/push.ts`, without a library. The button under today's page (`look/notify.js`) shows only on a page from Curio's own server, in a browser that can do it; an iPhone can only from the home screen. `GET /api/push` gives the public key, and `PUT` or `DELETE /api/push` adds or removes a device. A device is kept only once its push service took a first message, so "on" means that it works. `curio up` tells each device once about a day, as soon as the page is there and before it listens to episodes: the headline and the first lines of the opening, so it costs no model call. A day without picks says nothing. A device that could not be told is tried at the next run, and one that is gone is forgotten; neither fails the run. `look/sw.js` is what the browser wakes up. It shows the message and opens today on a tap, and it keeps no pages.

## The skill
`skills/curio/SKILL.md` says when to use Curio and what never to do. The steps come from `curio workflow`, which looks at the workspace and prints the exact next commands, so they always match the installed version.

## Safety
- **The model gets no tools.** `claude` runs without tools, settings, MCP servers or session, in an empty temporary folder, with a time limit and a spending limit. One list in `src/writeup.ts` holds the flags, and `curio doctor` checks that the installed `claude` still knows them.
- **Its answer is checked.** Unknown ids, text that is too long, HTML, links and email addresses are refused, and the item falls back to its teaser.
- **The network is guarded.** Every request goes through `guardedFetch`. It refuses private, loopback and tailnet addresses, checks again on each redirect, and connects to the address it checked. `allow host:` in `sources.txt` is the way to follow a feed at home.
- **Text from outside is data**: in the prompt, on the page and in the terminal.
- **The folder you are in has no say.** The built program ignores an `.env` or `bunfig.toml` there, which could otherwise run code or change settings. `scripts/smoke.ts` checks it on every system.
- **A notification is sealed** for the one browser that asked (RFC 8291). The push service learns that something came from your Curio, never what. The key that signs them (RFC 8292) is made by Curio, and is in the database with the devices, because they only listen to that key. It opens nothing else. A device's address is a secret too, so only its host is ever printed.
- **Keys** are never printed or logged, and programs that do not need them, such as the browser or ffmpeg, do not get them. `curio doctor` only says whether one is set.
- **The page stays private.** `curio share` serves it on 127.0.0.1 and lets `tailscale serve` show it to your own devices. It refuses a port that Tailscale Funnel opens to the internet. There is no public mode, because the page holds publishers' summaries, and publishers reserve rights on AI use and republishing.

## Left out on purpose
The full text of articles, search, accounts, a queue of episodes, and a ranking that learns. [lessons.md](lessons.md) says what the reader before Curio taught about most of these.
