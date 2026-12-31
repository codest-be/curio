# Rules

`curio reference` prints the grammar from the parser's own code. This page says what the lines mean. Changing what a line means needs a new keyword; `tests/fixtures/golden/` must pass unchanged.

## rules.txt
One rule per line. A line starting with `#` is a comment (no comments after a rule).
```
cap: 10                    most picks a day, 1 to 12, default 10, once
want: rust                 +50 score
mute: crypto               left out; beats want
mute source: example.com/news
```
Anything else fails `up` and `explain` with the file, line number, the line and the valid forms.

- **Words** match whole words, case-insensitively, in title plus teaser (never the body). A letter is any Unicode letter, digit or combining mark, so `économie` does not match `économiques`, `rust` does not match `Rustic` or `Trust`, and `rust` matches `Rust's` and `crypto-actif` is matched by `crypto`. Accents are not folded: `economie` and `économie` are different words; write both lines. Composed and decomposed accents are the same. Several words are a phrase: they must follow each other, with any whitespace between.
- A `want`/`mute` value takes no commas and no `#`; use one line per word.
- **Source** is an address with scheme, `www.` and a trailing slash ignored. It matches a feed address or an article address from its start, up to a `/`: `example.com/news` matches `example.com/news/feed.xml` but not `example.com/newsletter`. Subdomains are different hosts.

## sources.txt
One feed URL (http or https) per line, optional ` # label`. `allow host: <host>` lets feeds on that host be private or local (the address guard otherwise refuses them). Duplicate URLs count once.

## The ranking
1. **Candidates**: items first seen after the build time of the latest edition from an earlier day. After a week away that is a week of items; with no earlier edition it is everything. Once today's edition exists the window ends at its build time, so `explain` and a rerun see what the freeze saw. Later arrivals wait for tomorrow.
2. **Mute**: an item matching any `mute` or `mute source` line is out (`muted`), even if it matches a `want`.
3. **Score** = `100 * max(0.35, 0.5^(age_hours / 48)) + 50` if a `want` line matches. Age counts from the publish time, else first seen; a future or unreadable date counts as now. Items older than about 73 hours share the floor of 35, so there the newer one wins. Ties go to the newer item, then to the smaller id.
4. **Per source**: the best 2 of every source come first, or 4 when a `want` line asks for them. The rest (`enough from this source`) are only picked when places are left over.
5. **Count**: with n items left after step 2, `picks = min(cap, max(3, ceil(n / 2)), n)`. Never padded: a quiet day shows fewer.
6. The rest are `over the cap`.

## Freezing and the left-out count
The first `up` of a day (local date, not UTC) stores the picks in order, each with its "why" line made by code: `You asked for "rust"` when a `want` line boosted it, else what the day looked like: `The newest of 41 new items` for a lead, `One of 3 new from <source>` or `New from <source>` for the others. Muted items are not counted. A later run the same day changes nothing; only `up --fresh` re-picks. A day with no picks is frozen too.

`left out` is every item first seen in the window, from the sources you follow now, that is not a pick (muted ones included), shown at the end of the page. The list there holds the 50 nearest misses, without the muted ones.

## Write-ups
`missingWriteUps` returns the picks without a write-up, and nothing after 3 runs. Every `saveWriteUps` call counts as a run, a failed one too (empty list plus the reason as note). The page state is `ok` when every pick that can have one has it (an episode or video without a transcript cannot), `teasers only` when 3 runs are used up, else `pending`.

## explain
`curio explain <query>` takes an id prefix, a title substring, a source name, or a source or article address. It judges items in the window above against the rules as they are now. With several matches it lists them; with one it names the rule line that mattered and, in `--json`, gives a line to paste: `mute: <word>` for a pick, `want: <word>` for an item that was left out (none for a muted one: delete its line). Titles are cut to 80 characters with control characters removed.
