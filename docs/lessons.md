# Lessons from CurioStack

Curio is the small successor of CurioStack, a feed reader that ran for a while as a full app. These are the things it taught, in the order they cost the most.

## Process only what a person will see

One day the app spent about 198 million tokens, about $55, because it wrote a summary of everything it fetched. Almost none of it was read. Curio fetches everything but sends the model only the day's picks: at most 12 items, the title and up to 6,000 characters of each, in one call. The first 1,500 were not enough: ten long articles, written up from both, gave a summary of the introduction instead of the conclusion. Later, CurioStack itself moved to making summaries only when someone opens an item. Rules that cost nothing choose; the model only writes.

## Rules decide, and they can be explained

Ranking by a formula and plain-text rules is boring, and that is its value. You can say why an item is on the page, a test can assert the exact result, and a person can change it by editing a line. A model-written "why" line would be a guess. Curio composes it in code from the rule that fired, or from how many new items there were.

## Say what was left out, and why

A page that quietly shows fewer items looks like a broken page. Say how many were left out and which, and a quiet day says it is quiet. A stale page is worse than a short one, so past 26 hours the page shows a banner.

## Measure before keeping a smarter ranking

Asking the model for lower reasoning effort, hoping for speed, gave the same speed and the same score when it was measured. Embeddings were optional for the reading tools, which fall back to plain word overlap. Curio ships neither. Add one when a measurement says it helps, and keep the number.

## Be a polite client

Send a User-Agent that names you and the repository, and do not pretend to be a browser. Use conditional requests (ETag, Last-Modified), so a second run costs almost nothing. Cap a feed at 16 MB; a full-text feed really can pass 2 MB. Never follow an https link down to http.

## A busy host is not a dead feed

When a host answers 429 or 503, it is busy with you, not gone. Rest that host for 30 minutes or for what Retry-After asks, whichever is longer, and do not count it as a failed source. CurioStack once showed healthy video feeds as having trouble because one host answered 503 every morning.

That host is YouTube. Its feed service answers 503 to everyone, for any channel, for hours on many mornings, while the rest of YouTube works. A page made at 06:30 needs another way to a channel's newest videos.

## Guard the address you fetch

A feed item can point at `127.0.0.1`, a private network address or your tailnet. Resolve the host and refuse loopback, private, link-local and tailnet ranges. Check again on every redirect, and connect to the address you checked, not to a second lookup. If someone really wants a private feed, they opt in by name in `sources.txt`.

## A teaser is not an article

Many feeds carry only a sentence, a "Read more" or a bot-check page. Treat a short body, one that ends in an ellipsis, or a known block page as a teaser, and fetch the page for the picks. Only replace the feed text if the page contains the feed's opening words; otherwise you may be reading an error page. A summary written from a cut-off text will say that the article is cut off.

## Text from outside is data

Article text can contain instructions. The write-up call has no tools, runs in an empty folder, and gets the article inside a fenced block. Its answer is checked: known ids, length limits, no HTML, no URLs. A failed item shows its teaser instead. The same rule holds for the skill, for what the CLI prints, and for what Claude is told to show: titles only inside fenced blocks.

## Fail open, and say so

If the model is down or limited, build the page with the feeds' own teasers and say "teasers only" in the footer. Retry missing write-ups later the same day, a few times at most, never in a loop.

## A day is picked once

The first run of a day freezes the picks. A second run must not reshuffle what you may already have read. Re-picking is a separate, explicit command.

## Use the local date

A day starts and ends where the reader is. UTC dates put the morning edition on yesterday's page for half the world. Curio uses the machine's date.

## Plain text that Claude edits

A folder of text files that an assistant edits, and a command that applies them, beats an app with settings screens. The person sees a diff, agrees, and the tool stays small. The steps live in the command (`curio workflow`), so the skill never goes out of date.
