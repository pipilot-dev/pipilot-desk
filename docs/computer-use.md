# Computer use

PiPilot sees the screen and uses the mouse and keyboard in other apps. It is off by default (`pipilot.computerUse`, application scope, so a project cannot turn it on).

## The path of a step

1. The agent calls the `computer` tool (`extensions/pipilot-engine/computer-tool.mjs`). The tool exists only while the setting is on.
2. The extension passes it to the native command `_pipilot.computer` (`extensions/builtin/pipilot/computer.js`, `app/src/workbench/computer_use.rs`), which shows the Stop bar and runs the step on a background thread.
3. `app/src/computer.rs::perform` decides if the step is allowed, and `app/src/computer/{linux,macos,windows}.rs` carries it out.
4. The answer is a new picture, or `needs` with the app to ask about. The tool asks the person and tries again.

A picture is at most 1280 by 800, so that the model sees it unscaled. Points are pixels of the last picture (`View::point`).

## Rules

**Invariant:** the native side checks each step at the moment it happens: the app under the pointer for a click, the app with the keyboard for a key, again after every 16 characters of a text. A check in JavaScript would be old by the time of the click.

**Invariant:** PiPilot's own windows are never used, so the agent cannot answer the questions it asks or press Stop. Password managers and the system's password prompts are refused too (`is_off_limits`).

**Invariant:** nothing happens without the Stop bar. Stop sets a flag that the native side reads between keys, then runs `pipilot.stop`; it works when the agent or the extension host hangs.

- What the person allows holds for the conversation (`allowedApps` in `extensions/pipilot-engine/main.mjs`), also when the agent runs freely.
- A question brings the IDE to the front. The app it covered comes back before the step (`Session::covered`).

## Each system

- Linux: XTEST on X11. A Wayland session is refused with an explanation. A character that the layout lacks borrows an unused key for a moment.
- macOS: Quartz events and `screencapture`. The person grants Screen Recording and Accessibility in System Settings. Shortcuts go by the US key positions.
- Windows: `SendInput` and GDI. Windows keeps input from apps that run as administrator.

## Check a change

- `port/tools/checks/cargo-test -p app computer`: the rules, on a fake desktop.
- `bun test port/tools/package/computer.test.ts`: who is asked, and when.
- The three platform files need a real screen: open an app from the chat, type text with accents, drag, and press Stop during a long text.
