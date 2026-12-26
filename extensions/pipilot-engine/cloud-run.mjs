// A run in the cloud (`engine.js /work --cloud`): the same agent, started by a supervisor in a sandbox instead of the IDE.
// It holds a token for this one run instead of the person's sign-in, and it keeps what a restart needs on disk, so a
// restart neither loses a message nor charges a prompt twice.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const file = () => path.join(os.homedir(), '.pipilot', 'cloud-run.json');

/**
 * What was going on: the id the current prompt is charged under, whether it is still being worked on, what waits, which
 * messages came, and the current prompt with the length of the saved chat before it.
 */
export const saved = {
	read() { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return undefined; } },
	write(state) {
		fs.mkdirSync(path.dirname(file()), { recursive: true, mode: 0o700 });
		// Whole or not at all: the sandbox can end at any moment.
		fs.writeFileSync(`${file()}.new`, JSON.stringify(state), { mode: 0o600 });
		fs.renameSync(`${file()}.new`, file());
	},
};

/** The build puts a look at this in the CLI's currentSession(). The commands the agent runs do not get to see it. */
export function useRunToken() {
	globalThis.pipilotRunToken = process.env.PIPILOT_RUN_TOKEN;
	delete process.env.PIPILOT_RUN_TOKEN;
}

export const ADDENDUM = leftOut => `

## You are working in the cloud

The person moved this work from their computer to this sandbox and may be away. Their project is in the current folder. These rules replace the preview rules above:
- You cannot reach their computer, their editor or a screen. Check your work with commands and tests.
- Work without waiting for them. Ask only when you cannot go on without an answer.
- Do not publish or deploy. The tools publish_instant, research and read_url do not exist here: look things up with curl. They bring your changes back to their computer and review them there.
- Leave version control to them: do not commit, unless they ask for it.
- Dependencies may not be installed yet: install them when you need them.
- For work of several steps, keep a todo list with todo_write: the person sees it when they come back.${leftOut.length ? `
- These files were left out because they may hold secrets: ${leftOut.join(', ')}. Do not guess what is in them, and say so when something needs them.` : ''}`;

/** How many messages of the chat are saved: a prompt that came later is not among them. */
export function savedLength(sessionId) {
	try { return JSON.parse(fs.readFileSync(path.join(os.homedir(), '.pipilot', 'sessions', `${sessionId.replace(/[^A-Za-z0-9_-]/g, '')}.json`), 'utf8')).transcript.length; } catch { return 0; }
}

/** What the model reads when it carries on. The tags keep it out of the conversation the person sees. */
export const carryOn = restarted => `<pipilot-mode>${restarted ? 'You were interrupted and started again.' : 'The person moved this work to the cloud while you were busy with it.'} Look at the state of the files, then carry on with the task of this conversation where it stopped.</pipilot-mode>`;
