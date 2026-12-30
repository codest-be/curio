---
name: verify-curio
description: Prove that Curio works by running it as a person would, against real feeds, before saying a change is done. Use after any change to src/, look/, install.sh or the docs that describe behaviour.
---

# Verify Curio

`bun run check` is not proof: its tests use plain http on this machine. They once stayed green while every real https feed failed.

## Launch
From the repository root. `$RUN` is yours alone, so two people can verify at once.

```sh
RUN=$(mktemp -d); mkdir -p "$RUN/evidence"; curio() { bun src/cli.ts "$@"; }
curio init "$RUN/reading"
cp .claude/skills/verify-curio/sources.txt "$RUN/reading/sources.txt"
```

## Doctor
`curio doctor --dir "$RUN/reading"` must show no `fail`. `claude` on `warn` means write-ups cannot be verified: report that part as inconclusive, not as passed.

## Drive
Open the file in `features/` for what changed. Before a release, drive all of them. Each says what a person does and what proves it.

## Evidence
- Keep the command and its whole output: `set -o pipefail; ... 2>&1 | tee "$RUN/evidence/<feature>.txt"`, so that a failure still shows in the exit code.
- Read the result itself: rows in `$RUN/reading/.curio/db.sqlite`, the HTML in `site/`, a screenshot at 390 and 1280 wide. Look at the screenshot.
- `up` calls the model at most once a run, twice when it listens. Do not loop `up --fresh`.
- Answer per feature: pass, fail or inconclusive, with the line that shows it. Never soften a check to make it pass; write what is missing.

## Cleanup
Copy `$RUN/evidence` somewhere safe first, then remove `$RUN/reading`. Stop only servers you started.
