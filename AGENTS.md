# Instructions for coding agents

Read `README.md` for what this is, `CONTRIBUTING.md` for the build and the rules, and `ARCHITECTURE.md` before a change to `native/`. `docs/README.md` maps the native code to its documents.

- Run the narrowest test that covers a change: `port/tools/checks/cargo-test [-p <crate>] <filter>` for Rust, `bun test <path>` for `port/tools`.
- `unsafe` only in `app` and `exthost`, each block under a `// SAFETY:` comment.
- No I/O and no work in proportion to the whole document on the main thread.
- Do not push a release tag or publish a release unless the owner asks.
