# Rules

## Sub-features
`cap`, `want`, `mute`, `mute source`, typos, `explain`, `reference`.

## How to get to it (user POV)
Say "less sport" to Claude, or edit `rules.txt`.

## Driving it with the shell
1. Take a word from a title on the page, add `mute: <word>`, run `up --fresh`: that title is gone.
2. `curio explain "<title>"` says muted and names the line.
3. Take a word from an item that was left out, add `want: <word>`: it is picked, and its "Why this?" says you asked for it.
4. Write `mte: x`: exit 1 with the file, the line number and the valid forms. The page is untouched.

## Gotchas
Words match whole words in title and teaser only. A plain `up` never picks again.
