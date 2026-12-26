# Cloud agents

A chat and its project move to a sandbox, the agent goes on there with this computer off, and the changes come back. The IDE's half is here. The sandbox and its API belong to the PiPilot platform; `port/tools/package/cloud-stand-in.ts` stands in for both in the tests.

## The path of a run

1. `extensions/builtin/pipilot/cloud.js` asks the person, then tells the agent process to stop and hand over (`handOver` in `extensions/pipilot-engine/main.mjs`).
2. `Changes.snapshot` records the folder, and `bundle.js` packs it with the chat. `archive.js` writes and reads the `.tar.gz`.
3. The run is created, and the archive goes straight into its sandbox in pieces of 1 MB (`upload`), from where it got to after a break. PiPilot's database and storage never hold project files. Then the agent there starts: `node engine.js /work --cloud`, the same agent with `cloud-run.mjs`.
4. `watch` reads the run's messages from the last one seen and hands them to the chat, which draws them like its own. They also tell the status, sooner than the API does.
5. "Bring changes back" ends the run, downloads the result and merges it into the folder. The chat goes on here.

The cloud icon in the activity bar lists the runs of the account (`pipilot.cloudRuns`). A strip above the message box shows the one of this folder.

## Rules

**Invariant:** the person's sign-in never leaves the agent process on their computer. It signs the API calls there (`cloud` in `main.mjs`). The sandbox gets `PIPILOT_RUN_TOKEN`, which works for one run, and the commands of the agent do not see it.

**Invariant:** files that look like secrets go along only when the person ticks them. A remote's address can hold a password, so the repository goes without its settings.

**Invariant:** nothing the person did is dropped. A file they did not touch is replaced, one they did is merged, and what cannot be merged is put beside theirs as `name.cloud.ext`. All of it shows up in the change review, where it can be undone.

**Invariant:** no name in a result leads out of the project, through a link or into `.git` (`placeFor`).

**Invariant:** a prompt is charged once. Work that moves keeps its `x-pp-turn` id, and so does a restarted agent (`~/.pipilot/cloud-run.json` in the sandbox).

- The agent in the cloud never waits for an approval, so it has no tool that publishes.
- A saved chat brings its messages, not its instructions: those of the IDE and of the cloud differ. The build makes that change to the agent loop (`build-pipilot-engine`).
- The feature is off until the API's `limits` answers `allowed: true` for the account.

## The agent in the sandbox

It reads one JSON message a line. The supervisor sends the first:

`{ "type": "start", "sessionId", "turnId"?, "tier", "mode", "prompt"?: { "text", "images"? }, "autoApprove", "leftOut": [path], "restarted"?: true }`

`sessionId`, `turnId` and `leftOut` come from `run.json` in the upload, the rest from the `start` call. Without a prompt the agent carries on with the last one of the chat. After a crash the supervisor sends the same message with `restarted`, and the agent goes on with what it had saved.

Then come the person's messages. A `prompt` has an `id`. The agent answers `delivered` with that `id` when it starts on it, and keeps the ids it knows on disk, so a prompt that is sent twice runs once. `busy: false` comes only when nothing waits any more. `question` has a `title`, `permission` a `tool`, for lists that show what is asked.

It calls the model at `PIPILOT_LLM_BASE` + `/chat/completions`, and nothing else of the platform that it depends on. `PIPILOT_API_ROOT` and `PIPILOT_SUPABASE_URL` are only read to look for connected services, which the run's token does not open.
