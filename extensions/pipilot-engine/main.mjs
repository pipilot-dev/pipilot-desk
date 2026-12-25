// The PiPilot agent as a child process of the IDE: one JSON message per line on stdin and stdout.
// It is the CLI's own agent loop, sign-in and plan, so the IDE holds no provider key and no second account system.
import crypto from 'node:crypto';
import readline from 'node:readline';
import { login } from '@pipilot/cli/dist/auth.js';
import { API_ROOT, DEFAULT_TIER, LLM_BASE, TIERS } from '@pipilot/cli/dist/config.js';
import { currentSession, NotSignedIn } from '@pipilot/cli/dist/session.js';
import { FileSessionStore, newSessionId } from '@pipilot/cli/dist/sessions.js';
import { clear } from '@pipilot/cli/dist/store.js';
import { PiPilotAgent } from '@pipilot/cli/dist/ui/PiPilotAgent.js';
import { createOpenAIClient } from 'anyclaude-sdk';
import { MessageQueue } from 'anyclaude-sdk/queue';
import { usage } from './plan.mjs';
import { previewServer } from './preview-tool.mjs';

const cwd = process.argv[2];
process.chdir(cwd);
const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
// Only protocol lines go to stdout.
console.log = console.info = (...parts) => {
	const line = parts.join(' ');
	// The CLI prints the sign-in address for when the browser does not open, or opens the wrong profile.
	const url = /visit:\s+(https:\S+)/.exec(line)?.[1];
	if (url) send({ type: 'signInUrl', url });
	else process.stderr.write(`${line}\n`);
};

const ADDENDUM = `

## You are inside PiPilot IDE

The person sees the files and your edits in the editor beside this chat. These rules replace the preview rules above:
- To show or check work, use the preview tool (mcp__ide__preview). It runs phone, desktop and web apps inside the IDE.
- Publish to a public URL only when the person asks for a link or asks to publish.
- The pipilot_account tools reach the person's PiPilot account in the cloud: their projects, builds, deployments and media. They act on the cloud copy, not on the files open here.
- After you change an app that has a preview, open it and use it like a person would before you say the change works.`;

const store = new FileSessionStore();
const waiting = new Map();
let nextId = 0;
const ask = message => new Promise(resolve => {
	const id = ++nextId;
	waiting.set(id, resolve);
	send({ ...message, id });
});

let agent;
let sessionId;
let tier = DEFAULT_TIER;
let autoApprove = false;
const allowed = new Set();
let token = '';
// One id per message the person sends. The server charges a prompt once per id, however many model calls the agent
// makes, exactly as for the web builder. Without it each call would arrive with nothing tying it to the prompt.
let turnId = '';
let turnSent = true;
const modelHeaders = { 'x-pp-sdk': '1', get 'x-pp-turn'() { turnSent = true; return turnId; } };
let plan = null;
let chargedSincePlan = 0;
function newTurn() { turnId = crypto.randomUUID(); turnSent = false; chargedSincePlan++; }
// Messages sent while the agent works. It takes one per step, and each is a prompt of its own: the new id is made when
// the agent takes the message, so every one delivered is charged once and a removed one is not. Nothing is delivered
// before the current id has gone out on a model call, or that prompt would go uncharged.
class PromptQueue extends MessageQueue {
	shift() {
		if (!turnSent) return undefined;
		const message = super.shift();
		if (message) { newTurn(); send({ type: 'delivered', id: message.id }); }
		return message;
	}
}
let queue = new PromptQueue();
const promptsLeft = () => !plan || plan.premiumLimit === undefined || plan.premiumLimit < 0 || plan.standardLimit < 0 ? Infinity
	: Math.max(0, plan.premiumLimit - plan.premiumUsed) + Math.max(0, plan.standardLimit - plan.standardUsed) - chargedSincePlan;
async function showUsage() {
	const read = await usage(await currentSession());
	if (read) { plan = read; chargedSincePlan = 0; }
	send({ type: 'usage', usage: plan });
}
// PiPilot's account tools, the ones behind the WhatsApp agent. Same session, read on every request so a refresh applies.
const accountServer = { type: 'http', url: `${API_ROOT}/mcp`, headers: { get Authorization() { return `Bearer ${token}`; } } };
const READS_ACCOUNT = /^mcp__pipilot_account__(list_projects|get_account|get_project|search_project|read_source|get_job|list_jobs|media_guide|search_stock)$/;
let running = false;

function createAgent(resume) {
	sessionId ??= newSessionId();
	agent = new PiPilotAgent({
		cwd, tier, yolo: false, sessionId, resume,
		addendum: ADDENDUM,
		headers: modelHeaders,
		messageQueue: queue,
		mcpServers: { ide: previewServer(cwd, target => ask({ type: 'openPreview', target })), pipilot_account: accountServer },
		onNotice: text => send({ type: 'notice', text }),
	});
	agent.setPermissionHandler(async ({ tool, input }) => {
		if (autoApprove || allowed.has(tool) || tool === 'mcp__ide__preview' || READS_ACCOUNT.test(tool)) return 'allow';
		const answer = await ask({ type: 'permission', tool, input });
		if (answer === 'always') allowed.add(tool);
		return answer === 'deny' ? 'deny' : 'allow';
	});
}

async function account() {
	try {
		const session = await currentSession();
		token = session.access_token;
		send({ type: 'account', signedIn: true, email: session.email, tiers: TIERS, tier });
		await showUsage();
	} catch (error) {
		send({ type: 'account', signedIn: false, tiers: TIERS, tier, error: error instanceof NotSignedIn ? undefined : error.message });
	}
}

async function run(text) {
	running = true;
	send({ type: 'busy', busy: true });
	try {
		token = (await currentSession()).access_token;
		newTurn();
		if (!agent) createAgent(false);
		const current = agent;
		for await (const event of current.run(text)) {
			if (current !== agent) break;
			if (event.type === 'error') send({ type: 'error', text: event.error?.message ?? String(event.error) });
			else if (event.type === 'tool_result') send({ type: 'toolResult', id: event.toolCallId, text: String(event.result.content ?? '').slice(0, 4000), isError: event.result.isError });
			else if (event.type === 'tool_call') send({ type: 'tool', ...event.toolCall });
			else if (event.type === 'text') send({ type: 'text', text: event.text });
		}
	} catch (error) {
		send({ type: 'error', text: error.message });
	} finally {
		running = false;
		// Sent in the instant the agent finished: it becomes the next prompt.
		const [next] = queue.list();
		if (next) {
			queue.remove(next.id);
			send({ type: 'delivered', id: next.id });
			void run(next.content);
		} else {
			showUsage().catch(() => {});
			send({ type: 'busy', busy: false });
		}
	}
}

// An edit of the selected code: one model call and one prompt, apart from the chat and safe to run beside it.
const inlineEdits = new Map();
async function inlineEdit({ id, instruction, path, language, before, selection, after }) {
	const abort = new AbortController();
	inlineEdits.set(id, abort);
	try {
		const session = await currentSession();
		const turn = crypto.randomUUID();
		chargedSincePlan++;
		const client = createOpenAIClient({ baseUrl: LLM_BASE, apiKey: session.access_token, model: tier, headers: { 'x-pp-sdk': '1', 'x-pp-turn': turn } });
		const { text } = await client.streamChat([
			{ role: 'system', content: 'You edit code inside an editor. Reply with ONLY the code that replaces the text between <selection> tags: no explanation, no Markdown fence, no tags. Keep its indentation and style, and keep everything the instruction does not ask to change. The surrounding code is context, never repeat it.' },
			{ role: 'user', content: `File: ${path} (${language})\n<before>${before}</before>\n<selection>${selection}</selection>\n<after>${after}</after>\n\nInstruction: ${instruction}` },
		], { model: tier, signal: abort.signal, onToken() {} });
		if (!text?.trim()) throw new Error('The model returned nothing. Try again.');
		send({ type: 'inlineEdit', id, text: text.replace(/^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/, '$1').replace(/^<selection>([\s\S]*)<\/selection>$/, '$1') });
		showUsage().catch(() => {});
	} catch (error) {
		send({ type: 'inlineEdit', id, error: abort.signal.aborted ? 'cancelled' : /\b(402|429)\b/.test(error.message) ? "You've used today's prompts. They reset at midnight UTC." : error.message });
	} finally { inlineEdits.delete(id); }
}

const words = content => typeof content === 'string' ? content : (content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');

const handlers = {
	account,
	prompt: ({ text }) => {
		if (!running) return run(text);
		// Refused here because the server's refusal would end the run that is under way.
		if (promptsLeft() - queue.size <= 0) { send({ type: 'returned', texts: [text] }); send({ type: 'notice', text: 'You have no prompts left today for another message. The current work continues.' }); return; }
		send({ type: 'queued', id: queue.push(text), text });
	},
	unqueue: ({ id }) => { if (queue.remove(id)) send({ type: 'unqueued', id }); },
	answer: ({ id, value }) => { waiting.get(id)?.(value); waiting.delete(id); },
	inlineEdit,
	cancelInlineEdit: ({ id }) => inlineEdits.get(id)?.abort(),
	stop: () => {
		for (const resolve of waiting.values()) resolve('deny');
		waiting.clear();
		// The CLI's loop ends for good when aborted: the next message starts a new one on the saved conversation.
		const undelivered = queue.list().map(message => message.content);
		queue = new PromptQueue();
		if (undelivered.length) send({ type: 'returned', texts: undelivered, all: true });
		agent?.abort();
		agent = undefined;
		if (sessionId) createAgent(true);
	},
	tier: ({ value }) => { if (TIERS.includes(value)) { tier = value; agent?.setTier(value); } },
	autoApprove: ({ value }) => { autoApprove = value === true; },
	newChat: () => { handlers.stop(); agent = undefined; sessionId = undefined; allowed.clear(); },
	sessions: async () => send({ type: 'sessions', sessions: (await store.list()).filter(row => row.cwd === cwd).slice(0, 30).map(({ sessionId: id, title, updatedAt }) => ({ id, title, updatedAt })) }),
	open: async ({ id }) => {
		handlers.newChat();
		const row = await store.get(id);
		if (!row || row.cwd !== cwd) return;
		sessionId = id;
		createAgent(true);
		send({ type: 'history', messages: row.transcript.map(entry => ({ role: entry.message?.role ?? entry.role, text: words(entry.message?.content ?? entry.content) })).filter(entry => entry.text && (entry.role === 'user' || entry.role === 'assistant')) });
	},
	signIn: async () => {
		try { await login(); } catch (error) { send({ type: 'error', text: error.message }); }
		await account();
	},
	signOut: async () => { handlers.newChat(); await clear(); await account(); },
};

readline.createInterface({ input: process.stdin }).on('line', line => {
	let message;
	try { message = JSON.parse(line); } catch { return; }
	Promise.resolve(Object.hasOwn(handlers, message.type) ? handlers[message.type](message) : undefined).catch(error => send({ type: 'error', text: error.message }));
}).on('close', () => process.exit(0));
send({ type: 'ready' });
