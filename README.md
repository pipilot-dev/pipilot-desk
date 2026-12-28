# PiPilot IDE

Build apps by describing them, and edit every line yourself when you want to. PiPilot IDE is a native desktop code editor with the PiPilot agent beside your code and live previews of the web, phone and desktop apps you make.

- **An agent that does the work.** It reads your project, edits files, runs commands and checks its own result in the preview. It asks before it changes anything unless you tell it not to.
- **A chat with room to work.** Beside your code or as a full editor tab. Agent, Plan and Ask modes, `@` for files, `/` for commands and your project's skills, images, follow-ups while it works, and every change shown as a diff.
- **An IDE you change by asking.** PiPilot can use your installed extensions, find and install new ones, change settings, themes and shortcuts, rename and format with the language servers, and build a small extension of your own. It asks before each change, and it cannot loosen its own limits.
- **Everything one click away.** Browser, phone preview, terminal and chat sit at the top right of the window (`Ctrl+Alt` with `B`, `M`, `T` or `C`).
- **Previews in the editor.** iPhone, Android, Windows, macOS, Linux and the browser. Phone and desktop previews run through [Shipvo](https://shipvo.dev).
- **A real browser inside.** Any website opens in an editor tab, in your system's own web engine, with history, bookmarks, phone and tablet sizes, find, zoom, a console and developer tools. Point at anything on a page to talk about it with PiPilot, or let PiPilot use the page itself. It asks you before it uses a site that is not your own app.
- **Start from an idea.** The Welcome page asks what to build, makes a folder for it where you choose, opens it and starts. It also has the first set-up, a tour and what is new in each version.
- **Your choice of model.** PiPilot's own, free ones through Kilo without a key or an account, your own API keys, Ollama or LM Studio on your computer, or any server that speaks as OpenAI's or Anthropic's does. Keys stay in the system's keychain.
- **Free AI, one press away.** The browser's Free AI button opens [Duck.ai](https://duck.ai) for chat, pictures and voice, without an account (`Ctrl+Alt+I`). A bar under the page sends its answers, pictures or any text you select to PiPilot, and takes downloads from any site. Select code and choose Ask Free AI to go the other way. Choose Free AI as the chat's model and it becomes PiPilot's agent, with the same tools, modes and approvals and without using your prompts: PiPilot does the work and prepares each next message. Duck.ai is DuckDuckGo's service, with its own terms and daily limits.
- **Attach and speak.** Add pictures, PDFs, Word, Excel, PowerPoint, text files and folders to a message, or drop them on the chat from the desktop, the Explorer or a tab. On Windows and macOS the microphone button uses the system's own dictation, with nothing to download.
- **An always-on agent.** Give it routines in the side bar: at a time, every so often, or when a folder or a web page changes. It works with files, commands, the browser and, with computer use, your apps, asks before it changes something, and goes on in the tray when you close the window. Its folder and memory are plain files in `~/PiPilot Agent`.
- **Computer use, when you turn it on.** PiPilot can see your screen and use the mouse and keyboard in other apps, on macOS, Windows and Linux with X11 (not yet Wayland). It is off until you switch it on in the chat's + menu, asks before it uses each app, never touches PiPilot itself or password managers, and a Stop button stays on top of everything.
- **One account.** Sign in with the PiPilot account you already have. The same plan and daily prompts apply here, on the web and on WhatsApp.
- **A real editor.** Language support, debugging, Git, terminals, search, settings, keyboard shortcuts and extensions from Open VSX, drawn natively in Rust instead of in a browser window.

## Download

Releases are at [pipilot-desk/releases](https://github.com/pipilot-dev/pipilot-desk/releases). The app updates itself from there and from nowhere else. [CHANGELOG.md](CHANGELOG.md) says what each one brings.

Previews need [Node.js](https://nodejs.org) 22 or later. The agent needs nothing installed.

## Where things are

| Part | Folder |
| --- | --- |
| The app: windows, editor, terminal | `native/` (Rust, GPUI) |
| The chat you see | `native/crates/app/src/workbench/chat/` |
| What the chat, browser and previews do | `extensions/builtin/pipilot/` |
| The agent process behind the chat | `extensions/pipilot-engine/` |
| Colours and default settings | `extensions/builtin/pipilot-theme/` |
| Names, links and the update address | `port/product.json` |
| Build, packaging and release tools | `port/tools/`, `.github/workflows/release.yml` |

To build it, see [CONTRIBUTING.md](CONTRIBUTING.md). To publish a version, see [Releasing](CONTRIBUTING.md#releasing).

## Credits

PiPilot IDE is a modified version of [RSCode](https://github.com/rokartur/rscode) by Artur Rok (Apache License 2.0), which is derived from [Visual Studio Code](https://github.com/microsoft/vscode) by Microsoft (MIT License). It is not made or endorsed by either. [NOTICE.txt](NOTICE.txt) has the full notices.

Licensed under the [Apache License 2.0](LICENSE.txt).
