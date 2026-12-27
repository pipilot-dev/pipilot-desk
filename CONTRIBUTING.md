# Working on PiPilot IDE

## Build

You need Rust (stable), [Bun](https://bun.sh) 1.4.5, Node.js 24, [Zig](https://ziglang.org/download/) (the version `.github/actions/setup` installs) and CMake. On macOS also the full Xcode 26 and its Metal Toolchain. The packages Linux needs are in `.github/actions/setup`.

```sh
git clone --branch 1.151.0 --depth 1 https://github.com/microsoft/vscode upstream
(cd upstream && npx -y pnpm@12.26.0 install && npx -y pnpm@12.26.0 run compile)
bun port/tools/build/build-exthost
(cd native && cargo build --release --locked -p app)
native/target/release/pipilot-ide
```

`build-exthost` also builds the agent (`port/tools/build/build-pipilot-engine`). Run it again after a change to `extensions/pipilot-engine/`, `port/patches/` or `port/product.json`. Files in `extensions/builtin/pipilot/` need only a window reload.

## Rules

- This is our own product, not a mirror: we do not follow RSCode's or VS Code's releases. Take a fix from them only when we need it.
- Leave out what PiPilot does not use. Built-ins of VS Code that we do not ship are in `REMOVED_BUILTINS` (`native/crates/exthost/src/scan.rs`).
- Never edit `upstream/`. A change we need there is a file in `port/patches`.
- Keep `LICENSE.txt` and `NOTICE.txt`, and never use the names or logos of RSCode or VS Code as ours.
- The repository is public: no credentials, personal data or internal links.
- `docs/` and `ARCHITECTURE.md` explain how the native code is built. They come from RSCode and describe it by that name.

## How prompts are charged

Every model call carries an `x-pp-turn` id, and the server charges one prompt per id. `extensions/pipilot-engine/main.mjs` makes a new id for each message the person sends, including messages sent while the agent is working: those get theirs when the agent takes them. Do not reuse an id, and do not make one for a step of the agent.

## Releasing

1. Raise `release` in `port/product.json` and commit.
2. On the Actions page, run **Release** on `main`. It builds every platform and keeps the packages with the run.
3. Try them. **Try on Windows** opens a run's Windows build on a real machine and photographs its browser tab.
4. Run **Release** again with the id of the finished run as `draft`. It puts those packages on a **draft** release.
5. Publish the draft. That makes the tag `v1.151.0.<release>`, and installed copies update from it.

Without the secrets of the `macos-signing` environment the Mac apps are signed ad hoc: people allow them once, and they do not update themselves. Windows packages are not signed yet, so Windows warns on first start.
