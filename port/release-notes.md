The first release of PiPilot IDE: a light, fast editor with PiPilot built in. Chat, a real browser, computer use and your VS Code extensions in one native app.

## Download

| System | File |
| --- | --- |
| Windows 10 and 11 | `PiPilotUserSetup-x64-….exe`, or the `win32-x64.zip` to run without installing |
| Mac with Apple silicon (M1 and later) | `darwin-arm64.dmg` |
| Mac with Intel | `darwin-x64.dmg` |
| Ubuntu, Debian | `linux-x64.deb` |
| Fedora, openSUSE | `linux-x64.rpm` |
| Arch | `linux-x64.pacman` |
| Any other Linux | `linux-x64.AppImage` or `linux-x64.tar.gz` |

Linux on ARM: the same files with `arm64`.

## The first start

These builds are not signed with a paid Windows or Apple certificate yet, so your system asks once whether you trust them.

- **Windows:** choose **More info**, then **Run anyway**.
- **Mac:** drag PiPilot into Applications and open it once. Then go to **System Settings > Privacy & Security** and choose **Open Anyway**. The Mac app does not update itself yet: get new versions from this page.

## What is in it

**Build by describing**
- Say what you want on the Welcome page, choose a folder, and PiPilot starts building there.
- The agent reads your project, edits files, runs commands and checks its own result. It asks first, unless you choose Run freely.
- Agent, Plan and Ask modes, `@` for files, `/` for commands, and follow-ups while it works: reorder them, edit them or send one right away.
- Every change is shown as a diff. Keep it, or undo one file or all of them.
- Chats are saved by project. Search, rename or delete them.

**Your choice of model**
- PiPilot's own models with your plan.
- Free models through Kilo, without a key or an account. They have a limit, and may train on what you send.
- Free AI, which works through Duck.ai in the browser tab.
- Your own keys for OpenRouter, Gemini, OpenAI, Anthropic, Mistral, Groq, DeepSeek and more.
- Ollama and LM Studio on your computer, and as many OpenAI or Anthropic compatible servers as you like.

**See it run**
- A real browser in an editor tab, with bookmarks, phone and tablet sizes, a console and downloads. PiPilot can use it too.
- iPhone, Android, Windows, macOS, Linux and web previews beside your code.

**More ways to work**
- Drop pictures, PDFs, Office documents, files and folders on the chat. On Windows and Mac you can speak your message.
- Computer use lets PiPilot work in other apps. It is off until you turn it on, and asks for each app.
- Cloud agents go on with a chat after you close your computer (Pilot plan).

**A full editor**
- Language support, debugging, Git, terminals, search, themes, and extensions from Open VSX, drawn natively in Rust.
- A first set-up that brings your settings from VS Code, Cursor, Windsurf or VSCodium, a tour, and a page with what is new.

## Good to know

- The previews need [Node.js](https://nodejs.org) 22 or later. The agent needs nothing installed.
- Computer use does not work on Linux with Wayland yet.
- Speaking a message is not on Linux yet.

`SHA256SUMS` has the checksum of every file.
