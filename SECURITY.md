# Security

Found a way to make Curio do something it should not? Please report it [in private](https://github.com/codest-be/curio/security/advisories/new), not in an issue. Say which version (`curio version`), what you did and what happened.

Only the latest release gets fixes.

Worth reporting: a feed or page that reaches a private address, runs something, changes your rules or gets text past the checks on the write-up; a key that is printed or stored; a page that others than you can open.

Every program in a release has a proof of where it was built: `gh attestation verify <file> --repo codest-be/curio`.
