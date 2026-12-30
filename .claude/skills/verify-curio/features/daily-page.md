# The day's page

## Sub-features
Fetch, pick, write up, build; freeze for the day; `--fresh`; the page without Claude; the archive.

## How to get to it (user POV)
`curio up`, then open `site/index.html`.

## Driving it with the shell
1. `curio up --dir "$RUN/reading"`: six sources answer, the expired certificate is named as failed, exit 0.
2. `select position, item_id, in_short from picks`: 1 to 12 rows, at most two per source unless places were left over.
3. Look at it: `python3 -m http.server 8123 --bind 127.0.0.1 --directory "$RUN/reading/site" &` and open it at 390 and 1280 wide, light and dark. Nothing is wider than the screen, no request fails, each row opens, each link goes to the publisher.
4. Run `up` again: "Today was already picked", the same ids in the same order. If step 1 ended `ok`, `write_up_runs` did not change; otherwise it is one higher and only missing summaries were filled.
5. Hide Claude: `PATH=/usr/bin:/bin "$(which bun)" src/cli.ts up --fresh --dir "$RUN/reading"`: exit 0, a full page of teasers, the footer says "pending" and what to do.

## Gotchas
`site` is a link that is switched to the new build. The clock is local time, so the day changes at local midnight.
