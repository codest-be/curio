# Contributing

Open an issue before you build something new: Curio stays small on purpose, and a good idea can still be a no. A fix with a test is always welcome.

```sh
bun install
bun run check
```

`CLAUDE.md` has the house rules, for people too, and [docs/design.md](docs/design.md) says how it works. Your contribution falls under the [MIT licence](LICENSE).

A change that a person notices gets a line in `CHANGELOG.md`, under the next version.

## Releases

Only the maintainer makes a release. A published one is locked: its files and tag never change, and a mistake is fixed in the next version.

1. In a pull request, set the version in `package.json` and `.claude-plugin/plugin.json`, and finish its section in `CHANGELOG.md`. That section becomes the release notes.
2. After the merge, tag it on `main`: `git tag v0.1.0 && git push origin v0.1.0`.
3. The release run checks the versions and the notes, builds every program, and tries them on Linux, Mac and Windows. Then it waits.
4. Read the notes on the page of that run and approve it within three days, while the built files are kept. It then publishes exactly the files it tested.
