// The PiPilot agent as a child process of the IDE: one JSON message per line on stdin and stdout.
// It is the CLI's own agent loop, sign-in and plan, so the IDE holds no provider key and no second account system.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { login } from '@pipilot/cli/dist/auth.js';
import { API_ROOT, DEFAULT_TIER, LLM_BASE, TIERS } from '@pipilot/cli/dist/config.js';
import { currentSession, NotSignedIn } from '@pipilot/cli/dist/session.js';
import { FileSessionStore, newSessionId } from '@pipilot/cli/dist/sessions.js';
import { clear } from '@pipilot/cli/dist/store.js';
import { PiPilotAgent } from '@pipilot/cli/dist/ui/PiPilotAgent.js';
import { createOpenAIClient, LocalSandbox } from 'anyclaude-sdk';
import { MessageQueue } from 'anyclaude-sdk/queue';
import { loadSkillsFromFs } from 'anyclaude-sdk/skills';
import { usage } from './plan.mjs';
import { LOCKED_SETTING, ideTools } from './ide-tool.mjs';
import { previewServer } from './preview-tool.mjs';
import { ALWAYS, alwaysAddendum, alwaysTools, names, readMemory } from './always-tools.mjs';
import { computerTool } from './computer-tool.mjs';
import { FreeModel } from './free-model.mjs';
import { OwnModel } from './own-models.mjs';
import { fitted } from './fit.mjs';
import { windowsShell } from './shell.mjs';
import { ADDENDUM as CLOUD_ADDENDUM, carryOn, saved, savedLength, useRunToken } from './cloud-run.mjs';

const cwd = process.argv[2];
const cloud = process.argv.includes('--cloud');
if (cloud) useRunToken();
// The runs in the cloud have an address of their own: the website's does not know them.
const CLOUD_ROOT = process.env.PIPILOT_API_ROOT ? API_ROOT : 'https://core.pipilot.dev';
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

// The model server has a second address on the website. It takes over for a minute when the first cannot answer. The
// prompt's id goes along, so it is charged once. A run in the cloud has its own address and a token only that one takes.
const SPARE_LLM = `${API_ROOT}/api/llm/v1/chat/completions`;
let spareUntil = 0;
globalThis.pipilotModelFetch = async (url, init) => {
	init = { ...init, body: fitted(init.body) };
	// A server the person chose has no second address: their key and their code go there only.
	if (cloud || !url.startsWith(LLM_BASE)) return fetch(url, init);
	// Only the chat's own calls: an edit of selected code beside it stays PiPilot's.
	if (onFree && init.headers?.['x-pp-turn'] === turnId) return free.answer(JSON.parse(init.body));
	if (Date.now() > spareUntil) {
		const response = await fetch(url, init).catch(error => { if (init.signal?.aborted) throw error; return error; });
		if (response instanceof Response && response.status !== 401 && response.status < 500) return readable(response);
		process.stderr.write(`The model server did not answer: ${response instanceof Response ? `${response.status} ${(await response.clone().text().catch(() => '')).slice(0, 500)}` : response.message}\n`);
		const spare = await fetch(SPARE_LLM, init).catch(error => { if (init.signal?.aborted) throw error; });
		if (!spare?.ok) { if (response instanceof Response) return response; throw response; }
		spareUntil = Date.now() + 60_000;
		return readable(spare);
	}
	const response = await fetch(SPARE_LLM, init);
	if (!response.ok) spareUntil = 0;
	return readable(response);
};
/** An answer in one piece, or an error in one, as the stream the client reads. */
async function readable(response) {
	if (!response.ok || !response.headers.get('content-type')?.includes('json')) return response;
	const { error, choices, usage } = await response.json().catch(() => ({ error: { message: 'The answer could not be read.' } }));
	const { message, finish_reason } = choices?.[0] ?? {};
	return new Response(`data: ${JSON.stringify({ error, usage, choices: message && [{ delta: { content: message.content, tool_calls: message.tool_calls }, finish_reason }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
}

const EMPTY = 'PiPilot sent an empty answer. Send your message again, or choose another model.';
/** Why a prompt failed, for the person. The server's own words go to the log. */
function why(error) {
	const text = String(error?.message ?? error);
	// Already in plain words, by own-models.mjs.
	if (error?.own || answering && text.startsWith(answering.name)) return text;
	if (error instanceof NotSignedIn) return `Your sign-in has ended. Sign in again${ALWAYS === 'run' ? '' : ', then send your message once more'}.`;
	process.stderr.write(`The prompt failed: ${text.slice(0, 1000)}\n`);
	if (/model.*(chain|failed)|providers? failed|overloaded|\b50\d\b/i.test(text)) return "PiPilot's models are not answering right now. Your project and your sign-in are fine. Try again in a moment, or choose another model.";
	if (/\b(402|429)\b|rate.?limit/i.test(text)) return 'You have reached the limit of your plan for today. It starts again at midnight UTC. Until then you can ask Free AI, and bring its answer back here.';
	if (/\b413\b|too.?large/i.test(text)) return 'This chat has become too large to send. Start a new chat, or attach fewer or smaller files.';
	if (/\b401\b|unauthor/i.test(text)) return 'PiPilot did not accept your sign-in. Choose "Sign Out" from Show All Commands, then sign in again.';
	if (/\b403\b/.test(text)) return 'Your plan does not include this.';
	if (/fetch failed|network|socket|ECONN|ENOTFOUND|unable to connect/i.test(text)) return 'PiPilot could not be reached. Check your internet connection and try again.';
	return text;
}

const ADDENDUM = `

## You are inside PiPilot IDE

The person sees the files and your edits in the editor beside this chat. These rules replace the preview rules above:
- To show or check work, use the preview tool (mcp__ide__preview). It runs phone, desktop and web apps inside the IDE. Its web target is a real browser: open any site there, read it, press and type. For signing in, payments and captchas, hand over to the person: the page is on their screen.
- Publish to a public URL only when the person asks for a link or asks to publish.
- The pipilot_account tools reach the person's PiPilot account in the cloud: their projects, builds, deployments and media. They act on the cloud copy, not on the files open here.
- mcp__ide__look answers from the IDE and its installed extensions: after changing code, look at "problems" for the files you changed.
- When the person wants the IDE itself changed (a theme, setting, shortcut, extension or a new feature), do it with mcp__ide__change instead of explaining how.
- A word like @src/app.ts in a message names a file or folder of the project: read it before you answer.
- For work of several steps, keep a todo list with todo_write: the person watches it.
- After you change an app that has a preview, open it and use it like a person would before you say the change works.
- A check counts only if it ran. When a command cannot run or fails, find out why and try another way. If it still does not run, say that first in your report, leave its todo open, and do not call the work complete.${process.platform === 'win32' ? '\n- This computer runs Windows and your commands run in cmd.exe, unless a result says otherwise. Quote paths with double quotes.' : ''}`;

const COMPUTER_ON = `
- mcp__ide__computer sees the screen and uses the mouse and keyboard in other apps. The person turned it on for you: use it only for what they asked.`;
const COMPUTER_OFF = `
- You cannot see the screen or use other apps now. If the person asks for that, tell them to turn on "Computer use" in the + menu of this chat.`;

// What the person chose in the composer. The rule is enforced below as well as told: a model that ignores the text is
// still refused.
const MODES = {
	agent: '',
	plan: 'PLAN MODE. Study the project and write a plan: what to change, in which files, in what order, and how to check it. Do not change files or run commands. End with the plan; the person decides whether to build it.',
	ask: 'ASK MODE. Answer the question from the project and the web. Do not change files or run commands.',
};
const RULE = /\n*<pipilot-mode>[\s\S]*?<\/pipilot-mode>/g;
// A saved title can hold the start of the rule, cut short.
const titleOf = title => title.replace(/\s*<p?i?p?i?l?o?t?-?m?o?d?e?(?:>.*|…)$/, '');
let mode = 'agent';
/** The message as the model gets it. The mode goes last, so a saved chat keeps the person's words as its title. */
function contentOf({ text, images = [], mode: chosen }) {
	const full = MODES[chosen] ? `${text}\n\n<pipilot-mode>${MODES[chosen]}</pipilot-mode>` : text;
	return images.length ? [{ type: 'text', text: full }, ...images.map(({ type, data }) => ({ type: 'image', source: { type: 'base64', media_type: type, data } }))] : full;
}
/** A tool's result as the chat shows it; the model gets its pictures too. */
const resultText = content => Array.isArray(content) ? content.map(part => part.type === 'text' ? part.text : `[${part.type}]`).join('\n') : String(content ?? '');
const shown = ({ text, images, mode: chosen }) => ({ type: 'user', text, images, mode: chosen });

// The project's skills, as in Claude Code: .pipilot/skills and .claude/skills. Each is also a /command.
const disk = {
	readdir: async dir => (await fs.readdir(path.join(cwd, dir), { withFileTypes: true })).map(entry => ({ name: entry.name, isDir: entry.isDirectory() })),
	readFile: file => fs.readFile(path.join(cwd, file), 'utf8').catch(() => null),
};
let skills = [];
async function loadSkills() {
	const found = [...await loadSkillsFromFs(disk, '.pipilot/skills'), ...await loadSkillsFromFs(disk, '.claude/skills')];
	skills = found.filter((skill, index) => found.findIndex(other => other.name === skill.name) === index);
	send({ type: 'skills', skills: skills.map(({ name, description }) => ({ name, description })) });
}

if (process.platform === 'win32') {
	const run = windowsShell({ log: text => process.stderr.write(`${text}\n`) });
	LocalSandbox.prototype.exec = function (command, timeoutMs, env) { return run(command, { cwd: this.cwd, env: { ...process.env, ...this.opts.env, ...env }, timeoutMs }); };
}

const store = new FileSessionStore();
const waiting = new Map();
// Not from 0 in the cloud: a restarted agent must not take the answer to an older question for its own.
let nextId = cloud ? Date.now() : 0;
const ask = message => new Promise(resolve => {
	const id = ++nextId;
	waiting.set(id, resolve);
	keep();
	send({ ...message, id });
});

let agent;
let sessionId;
let tier = DEFAULT_TIER;
let autoApprove = false;
let computerUse = false;
/** The apps the person named for this routine. */
let routineApps = [];
/** The apps the person let the agent use in this conversation. */
const allowedApps = new Set();
const allowed = new Set();
let token = '';
/** The free AI works without an account; the tools of the account do not. */
let signedOut = false;
// One id per message the person sends. The server charges a prompt once per id, however many model calls the agent
// makes, exactly as for the web builder. Without it each call would arrive with nothing tying it to the prompt.
let turnId = '';
let turnSent = true;
/** The conversation with the free AI in the browser, and whether it answers now in place of PiPilot's models. */
let free;
let onFree = false;
/** The model the person chose in place of PiPilot's, for the next step. `answering`: the one of the prompt under way. */
let own;
let answering;
const modelHeaders = { 'x-pp-sdk': '1', get 'x-pp-turn'() { turnSent = true; return turnId; } };
let plan = null;
let chargedSincePlan = 0;
function newTurn(id = crypto.randomUUID()) { turnId = id; turnSent = false; if (!onFree && !own) chargedSincePlan++; keep(); }
/** In the cloud, what a restart needs. */
const taken = new Set();
let current;
const nowOn = prompt => { if (cloud) current = prompt.hidden ? undefined : { prompt, after: savedLength(sessionId) }; };
const keep = () => { if (cloud) saved.write({ turnId, running, current, taken: [...taken], asked: [...waiting.keys()], queued: queue.list().map(message => queue.prompts.get(message.id)) }); };
// Messages sent while the agent works. It takes one per step, and each is a prompt of its own: the new id is made when
// the agent takes the message, so every one delivered is charged once and a removed one is not. Nothing is delivered
// before the current id has gone out on a model call, or that prompt would go uncharged.
class PromptQueue extends MessageQueue {
	prompts = new Map();
	/** A prompt keeps the id it came with; one without gets the queue's. */
	add(prompt) { const id = this.push(contentOf(prompt)); prompt.id ??= id; this.prompts.set(id, prompt); keep(); return prompt.id; }
	at(id) { return this.items.findIndex(message => this.prompts.get(message.id).id === id); }
	ids() { return this.items.map(message => this.prompts.get(message.id).id); }
	/** Puts a message at another place in the line, and says what the line is now. */
	move(id, to) {
		const from = this.at(id);
		if (from < 0) return;
		this.items.splice(Math.max(0, Math.min(to, this.items.length - 1)), 0, ...this.items.splice(from, 1));
		keep();
		send({ type: 'queueOrder', ids: this.ids() });
	}
	drop(id) { const message = this.list().find(waiting => this.prompts.get(waiting.id).id === id); return !!message && this.remove(message.id); }
	shift() {
		if (!turnSent) return undefined;
		const message = super.shift();
		if (message) {
			const prompt = this.prompts.get(message.id);
			nowOn(prompt);
			newTurn();
			mode = prompt.mode;
			send({ type: 'delivered', id: prompt.id });
			send(shown(prompt));
		}
		return message;
	}
}
let queue = new PromptQueue();
/** Where the message was that the person took back to change it: what they send next goes there. */
let takenFrom;
const promptsLeft = () => onFree || own || !plan || plan.premiumLimit === undefined || plan.premiumLimit < 0 || plan.standardLimit < 0 ? Infinity
	: Math.max(0, plan.premiumLimit - plan.premiumUsed) + Math.max(0, plan.standardLimit - plan.standardUsed) - chargedSincePlan;
async function showUsage() {
	// The run's token reaches the model and nothing else.
	if (cloud) return;
	const read = await usage(await currentSession());
	if (read) { plan = read; chargedSincePlan = 0; }
	send({ type: 'usage', usage: plan });
}
let leftOut = [];
/** In the cloud: settled once the run is under way. What is sent before that waits, or it would start a run of its own. */
let begun;
const started = cloud ? new Promise(resolve => { begun = resolve; }) : undefined;
// PiPilot's account tools, the ones behind the WhatsApp agent. Same session, read on every request so a refresh applies.
const accountServer = { type: 'http', url: `${API_ROOT}/mcp`, headers: { get Authorization() { return `Bearer ${token}`; } } };
const READS_ACCOUNT = /^mcp__pipilot_account__(list_projects|get_account|get_project|search_project|read_source|get_job|list_jobs|media_guide|search_stock)$/;
let running = false;

function createAgent(resume) {
	sessionId ??= newSessionId();
	agent = new PiPilotAgent({
		withoutAccount: signedOut,
		contextLimit: own?.context,
		ownModel: (messages, options) => { if (onFree || !own) return undefined; answering = own; turnSent = true; return own.streamChat(messages, { ...options, doing: text => send({ type: 'doing', text }) }); },
		cwd, tier, yolo: false, sessionId, resume,
		addendum: cloud ? CLOUD_ADDENDUM(leftOut) : (ALWAYS ? alwaysAddendum(cwd, readMemory(cwd)) : ADDENDUM) + (computerUse ? COMPUTER_ON : COMPUTER_OFF),
		headers: modelHeaders,
		skills,
		onAskUser: question => ask({ type: 'question', title: question.question, question }),
		messageQueue: queue,
		// The IDE's tools need the person's computer. The account's own need their sign-in, and one of them publishes to
		// the web, where nobody is there to approve it.
		accountTools: !cloud && !signedOut,
		mcpServers: cloud ? {} : { ide: previewServer(cwd, {
			openPreview: target => ask({ type: 'openPreview', target }),
			useBrowser: request => ask({ type: 'browser', request }),
			// Asked also when the agent runs freely: the person may be signed in there.
			mayUse: async site => await ask({ type: 'permission', tool: 'mcp__ide__preview', input: { action: 'open', site }, once: true }) === 'allow',
		}, [...ideTools((kind, input) => ask({ type: 'ide', kind, input })), ...ALWAYS ? alwaysTools((name, input) => ask({ type: 'always', name, input }), cwd) : [], ...computerUse ? [computerTool({
			act: async request => await ask({ type: 'computer', request }) ?? { error: 'Stopped.' },
			// Asked also when the agent runs freely: this reaches beyond the project.
			mayUse: async input => (input.app ? names(routineApps, input.app) : routineApps.length > 0) || await ask({ type: 'permission', tool: 'mcp__ide__computer', input, once: true }) === 'allow',
			allowed: allowedApps,
		})] : []]), ...signedOut ? {} : { pipilot_account: accountServer } },
		onNotice: text => send({ type: 'notice', text }),
	});
	agent.setPermissionHandler(async ({ tool, input }) => {
		// Reading, planning and asking come from tools that never reach this handler, or are let through here.
		if (mode !== 'agent' && tool !== 'mcp__ide__preview' && tool !== 'mcp__ide__look' && tool !== 'ask_user_question' && tool !== 'skill' && !READS_ACCOUNT.test(tool)) {
			return { decision: 'deny', message: `Not allowed in ${mode} mode: do not change files or run commands. Use the reading tools, then give your ${mode === 'plan' ? 'plan' : 'answer'}.` };
		}
		if (tool === 'ask_user_question' || tool === 'skill' || tool === 'mcp__ide__look') return 'allow';
		// Changing the IDE outlives this project, so it is asked every time, also when the agent runs freely.
		if (tool === 'mcp__ide__change' && input.action === 'setting' && LOCKED_SETTING.test(input.key)) return { decision: 'deny', message: 'Only the person can change that setting, in Settings: it guards what the agent and extensions may do.' };
		if (tool === 'mcp__ide__change') return await ask({ type: 'permission', tool, input, once: true }) === 'allow' ? 'allow' : 'deny';
		// A routine works while nobody looks: only the person starts or ends one, whatever a page or a file told the agent.
		if (tool === 'mcp__ide__routines' && ['save', 'delete'].includes(input.action)) return await ask({ type: 'permission', tool, input, once: true }) === 'allow' ? 'allow' : 'deny';
		if (['mcp__ide__routines', 'mcp__ide__remember', 'mcp__ide__report'].includes(tool)) return 'allow';
		if (autoApprove || allowed.has(tool) || tool === 'mcp__ide__preview' || tool === 'mcp__ide__computer' || READS_ACCOUNT.test(tool)) return 'allow';
		const answer = await ask({ type: 'permission', tool, input });
		if (answer === 'always') allowed.add(tool);
		return answer === 'allow' || answer === 'always' ? 'allow' : 'deny';
	});
}

/** `failed` says why signing in did not work. */
async function account(failed) {
	try {
		const session = await currentSession();
		token = session.access_token;
		send({ type: 'account', signedIn: true, email: session.email, tiers: TIERS, tier });
		await Promise.all([handlers.sessions(), loadSkills()]);
		await showUsage();
	} catch (error) {
		send({ type: 'account', signedIn: false, tiers: TIERS, tier, error: failed ?? (error instanceof NotSignedIn ? undefined : error.message) });
	}
}

let toolsChanged = false;
function refreshTools() {
	if (!toolsChanged) return;
	toolsChanged = false;
	if (!agent) return;
	agent.abort();
	createAgent(true);
}

/** A prompt that was refused is in the saved chat: asked again of the free AI, it must not be there twice. */
async function askedAgain({ text, replaces = text }) {
	const transcript = sessionId ? [...await store.load(sessionId) ?? []] : [];
	const last = transcript.at(-1);
	if (last?.role !== 'user' || !replay([last]).some(event => event.text === replaces)) return;
	await store.save(sessionId, transcript.slice(0, -1));
	agent?.abort();
	createAgent(transcript.length > 1);
}

const warned = new Set();
/** `turn`: the id the prompt is already charged under, when this carries on with one. */
async function run(prompt, turn) {
	refreshTools();
	running = true;
	mode = prompt.mode;
	// Saved before anything is said about it: a restart must not lose the prompt or charge it again.
	nowOn(prompt);
	onFree = !!prompt.free;
	newTurn(turn);
	send({ type: 'busy', busy: true });
	if (prompt.id !== undefined) send({ type: 'delivered', id: prompt.id });
	if (!prompt.hidden && !prompt.again) send(shown(prompt));
	try {
		token = await currentSession().then(session => session.access_token, error => { if (onFree || own) return ''; throw error; });
		if (signedOut !== !token) { signedOut = !token; if (agent) createAgent(true); }
		if (onFree) await askedAgain(prompt);
		if (!agent) createAgent(false);
		if (prompt.free) {
			free ??= new FreeModel({ cwd, ask: message => ask({ type: 'freeTurn', ...message }) });
			free.compactAt = prompt.free.compactAt ?? free.compactAt;
			free.primed = prompt.free.answer;
		}
		const current = agent;
		let said = false;
		answering = undefined;
		for await (const event of current.run(contentOf(prompt))) {
			if (current !== agent) break;
			if (event.type === 'done' && !said) send({ type: 'error', text: EMPTY });
			said = true;
			if (event.type === 'error') send({ type: 'error', text: why(event.error) });
			else if (event.type === 'tool_result') send({ type: 'toolResult', id: event.toolCallId, text: resultText(event.result.content).slice(0, 4000), isError: event.result.isError });
			else if (event.type === 'tool_call') send({ type: 'tool', ...event.toolCall });
			else if (event.type === 'text') send({ type: 'text', text: event.text });
		}
	} catch (error) {
		send({ type: 'error', text: why(error) });
		// Shows the way to sign in again where the message box was.
		if (error instanceof NotSignedIn) await account();
	} finally {
		running = false;
		void answering?.tooSmall().then(text => { if (text && !warned.has(text)) { warned.add(text); send({ type: 'notice', text }); } });
		// Sent in the instant the agent finished: it becomes the next prompt.
		const [next] = queue.list();
		if (next) {
			queue.remove(next.id);
			void run(queue.prompts.get(next.id));
		} else {
			showUsage().catch(() => {});
			if (!cloud) handlers.sessions().catch(() => {});
			keep();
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
		const mine = own;
		const session = mine ? undefined : await currentSession();
		const turn = crypto.randomUUID();
		if (!mine) chargedSincePlan++;
		const client = mine ?? createOpenAIClient({ baseUrl: LLM_BASE, apiKey: session.access_token, model: tier, headers: { 'x-pp-sdk': '1', 'x-pp-turn': turn }, retry: { maxAttempts: 3 } });
		const { text } = await client.streamChat([
			{ role: 'system', content: 'You edit code inside an editor. Reply with ONLY the code that replaces the text between <selection> tags: no explanation, no Markdown fence, no tags. Keep its indentation and style, and keep everything the instruction does not ask to change. The surrounding code is context, never repeat it.' },
			{ role: 'user', content: `File: ${path} (${language})\n<before>${before}</before>\n<selection>${selection}</selection>\n<after>${after}</after>\n\nInstruction: ${instruction}` },
		], { model: tier, signal: abort.signal, onToken() {} });
		if (!text?.trim()) throw new Error('The model returned nothing. Try again.');
		send({ type: 'inlineEdit', id, text: text.replace(/^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/, '$1').replace(/^<selection>([\s\S]*)<\/selection>$/, '$1') });
		showUsage().catch(() => {});
	} catch (error) {
		send({ type: 'inlineEdit', id, error: abort.signal.aborted ? 'cancelled' : why(error) });
	} finally { inlineEdits.delete(id); }
}

/** A saved conversation as the messages that drew it the first time. */
function replay(transcript) {
	return transcript.flatMap(entry => {
		const { role, content } = entry;
		const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content ?? [];
		const text = blocks.filter(block => block.type === 'text').map(block => block.text).join('\n').replace(RULE, '').trim();
		if (role === 'assistant') return [...text ? [{ type: 'text', text }] : [], ...(entry.tool_calls ?? []).map(call => { let input = {}; try { input = JSON.parse(call.function.arguments); } catch {} return { type: 'tool', id: call.id, name: call.function.name, input }; })];
		if (role === 'tool') return [{ type: 'toolResult', id: entry.tool_call_id, text: text.slice(0, 4000), isError: /^(Error|Permission denied)\b/.test(text) }];
		if (role !== 'user') return [];
		const images = blocks.map(block => /^data:(image\/[\w+.-]+);base64,(.+)$/s.exec(block.image_url?.url ?? '')).filter(Boolean).map(([, type, data]) => ({ type, data }));
		return text || images.length ? [{ type: 'user', text, images }] : [];
	});
}

/** Ends the work and empties the line. */
function endWork() {
	for (const resolve of waiting.values()) resolve(undefined);
	waiting.clear();
	queue = new PromptQueue();
	// The CLI's loop ends for good when aborted: the next message starts a new one on the saved conversation.
	agent?.abort();
	agent = undefined;
	if (sessionId) createAgent(true);
}

const handlers = {
	account: () => account(),
	prompt: async ({ id, text, images, mode: chosen, free, replaces, again }) => {
		if (cloud) await started;
		// Sent again because it was not certain that it came.
		if (id !== undefined && taken.has(id)) return;
		if (id !== undefined) taken.add(id);
		const prompt = { id, text, images: images ?? [], mode: Object.hasOwn(MODES, chosen) ? chosen : 'agent', free, replaces, again };
		if (!running) return run(prompt);
		// Refused here because the server's refusal would end the run that is under way.
		if (promptsLeft() - queue.size <= 0) { send({ type: 'returned', texts: [text] }); send({ type: 'notice', text: 'You have no prompts left today for another message. The current work continues.' }); return; }
		const at = queue.add(prompt);
		send({ type: 'queued', id: at, text });
		if (takenFrom !== undefined && takenFrom < queue.size - 1) queue.move(at, takenFrom);
		takenFrom = undefined;
	},
	reorder: ({ id, to }) => queue.move(id, Number(to) || 0),
	/** Back in the message box, to change it there. */
	takeBack: ({ id }) => {
		const at = queue.at(id);
		if (at < 0) return;
		const { text, images } = queue.prompts.get(queue.list()[at].id);
		queue.drop(id);
		keep();
		takenFrom = at;
		send({ type: 'unqueued', id });
		send({ type: 'returned', texts: [text], images: images.map(({ type, data }) => `data:${type};base64,${data}`) });
	},
	/** Ends what the agent does now, and goes on with this message. The others wait on. */
	sendNow: ({ id }) => {
		if (!running || queue.at(id) < 0) return;
		queue.move(id, 0);
		const line = queue.list().map(message => queue.prompts.get(message.id));
		endWork();
		// `run` takes the first of them once the work has ended.
		for (const prompt of line) queue.add(prompt);
	},
	unqueue: ({ id }) => { if (queue.drop(id)) { keep(); send({ type: 'unqueued', id }); } },
	answer: ({ id, value }) => {
		// The IDE shows its own answers at once; it learns of one from the cloud when it reads the run again.
		if (cloud && waiting.has(id)) send({ type: 'answered', id, value });
		waiting.get(id)?.(value);
		waiting.delete(id);
		keep();
	},
	/** The first message of a run in the cloud, and again (with `restarted`) after the process ended by itself. */
	start: async ({ sessionId: id, turnId: turn, tier: chosen, mode: way, prompt, autoApprove: free, leftOut: missing, restarted }) => {
		if (!cloud || sessionId) return;
		sessionId = id;
		if (TIERS.includes(chosen)) tier = chosen;
		mode = Object.hasOwn(MODES, way) ? way : 'agent';
		autoApprove = free === true;
		leftOut = Array.isArray(missing) ? missing.map(String) : [];
		await loadSkills();
		const before = restarted ? saved.read() : undefined;
		for (const known of before?.taken ?? []) taken.add(known);
		// Whoever asked these is gone.
		for (const asked of before?.asked ?? []) send({ type: 'answered', id: asked });
		for (const waitingPrompt of before?.queued ?? []) send({ type: 'queued', id: queue.add(waitingPrompt), text: waitingPrompt.text });
		createAgent(!!await store.get(id));
		if (before && !before.running) { send({ type: 'busy', busy: false }); begun(); return; }
		// It stopped before the prompt was in the saved chat: that prompt starts over, on its first charge.
		const lost = before?.current && savedLength(id) <= before.current.after ? before.current.prompt : undefined;
		const work = lost ? run({ ...lost, id: undefined, again: true }, before.turnId) : before || !prompt ? run({ text: carryOn(!!before), images: [], mode, hidden: true }, before?.turnId ?? turn) : run({ text: prompt.text, images: prompt.images ?? [], mode });
		begun();
		await work;
	},
	/** The conversation leaves for the cloud: the work here ends, and what is needed to go on is told. */
	handOver: async ({ id }) => {
		const working = running;
		const turn = turnId;
		const queued = queue.list().map(message => queue.prompts.get(message.id));
		queue = new PromptQueue();
		if (working) handlers.stop();
		while (running) await new Promise(resolve => setTimeout(resolve, 20));
		send({ type: 'handedOver', id, sessionId: sessionId ?? newSessionId(), turnId: working ? turn : undefined, working, tier, queued });
	},
	/** A call of the cloud API with the person's sign-in, which never leaves this process. */
	cloud: async ({ id, body, seconds = 45 }) => {
		let answer;
		try {
			const response = await fetch(`${CLOUD_ROOT}/api/cloud/desk_runs`, { method: 'POST', signal: AbortSignal.timeout(seconds * 1000), headers: { Authorization: `Bearer ${(await currentSession()).access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
			answer = { status: response.status, data: await response.json().catch(() => undefined) };
		} catch (error) { answer = { status: error instanceof NotSignedIn ? 401 : 0, data: { error: error.message, code: error instanceof NotSignedIn ? 'signed_out' : 'unavailable' } }; }
		send({ type: 'cloud', id, ...answer });
	},
	inlineEdit,
	cancelInlineEdit: ({ id }) => inlineEdits.get(id)?.abort(),
	/** An answer the person brought from the free AI in the browser, to something they asked there: the agent goes on from it. */
	freeAnswer: ({ question, text, size, ...more }) => {
		if (cloud) return;
		if (running) { send({ type: 'notice', text: 'PiPilot is working. Bring the answer once it is done.' }); return; }
		return handlers.prompt({ ...more, text: question, free: { answer: { text, size } } });
	},
	stop: () => {
		const undelivered = queue.list().map(message => queue.prompts.get(message.id).text);
		if (undelivered.length) send({ type: 'returned', texts: undelivered, all: true });
		endWork();
	},
	tier: ({ value }) => { if (TIERS.includes(value)) { tier = value; agent?.setTier(value); } },
	ownModel: ({ model }) => {
		own = model ? new OwnModel(model) : undefined;
		// Its room for a conversation differs: the agent is made again on the same one.
		toolsChanged = true;
		if (!running) refreshTools();
	},
	autoApprove: ({ value }) => { autoApprove = value === true; },
	apps: ({ apps }) => { routineApps = apps.map(String); },
	computerUse: ({ value }) => {
		if (computerUse === (value === true)) return;
		computerUse = value === true;
		allowedApps.clear();
		// The tools of a running agent are fixed: it is made again on the same conversation, now or when it is done.
		toolsChanged = true;
		if (!running) refreshTools();
	},
	newChat: () => { handlers.stop(); agent = undefined; free = undefined; sessionId = undefined; allowed.clear(); allowedApps.clear(); },
	sessions: async () => send({ type: 'sessions', sessions: (await store.list()).filter(row => row.cwd === cwd).slice(0, 500).map(({ sessionId: id, title, updatedAt }) => ({ id, title: titleOf(title), updatedAt, open: id === sessionId || undefined })) }),
	/** Deletes a saved chat of this project for good. The open one ends first and leaves a new chat. */
	deleteChat: async ({ id }) => {
		if ((await store.get(id))?.cwd !== cwd) return;
		if (id === sessionId) {
			handlers.newChat();
			send({ type: 'history', events: [] });
			// Its work saves once more as it stops.
			for (let tries = 0; running && tries < 250; tries++) await new Promise(resolve => setTimeout(resolve, 20));
		}
		await store.remove(id);
		await handlers.sessions();
	},
	renameChat: async ({ id, title }) => {
		const name = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
		const row = name && await store.get(id);
		if (!row || row.cwd !== cwd) return;
		// As the store saves, which keeps the title a chat has. The time stays: a new name is not new work.
		await fs.writeFile(path.join(os.homedir(), '.pipilot/sessions', `${id.replace(/[^A-Za-z0-9_-]/g, '')}.json`), JSON.stringify({ ...row, title: name }), { mode: 0o600 });
		if (id === sessionId) send({ type: 'title', title: name });
		await handlers.sessions();
	},
	open: async ({ id }) => {
		handlers.newChat();
		const row = await store.get(id);
		if (!row || row.cwd !== cwd) return;
		sessionId = id;
		createAgent(true);
		send({ type: 'history', events: replay(row.transcript), title: titleOf(row.title) });
	},
	signIn: async () => {
		let failed;
		try { await login(); } catch (error) { failed = error.message; }
		await account(failed);
	},
	// For PiPilot's website in the IDE's browser: a code that signs it in once.
	siteCode: async ({ id }) => {
		let code;
		try {
			const { access_token } = await currentSession();
			const response = await fetch(`${API_ROOT}/api/cloud/idesignin`, { method: 'POST', headers: { Authorization: `Bearer ${access_token}` }, signal: AbortSignal.timeout(20_000) });
			if (response.ok) code = (await response.json()).code;
		} catch {}
		send({ type: 'siteCode', id, code: typeof code === 'string' ? code : undefined });
	},
	signOut: async () => { handlers.newChat(); await clear(); await account(); },
};

readline.createInterface({ input: process.stdin }).on('line', line => {
	let message;
	try { message = JSON.parse(line); } catch { return; }
	Promise.resolve(Object.hasOwn(handlers, message.type) ? handlers[message.type](message) : undefined).catch(error => send({ type: 'error', text: error.message }));
}).on('close', () => process.exit(0));
send({ type: 'ready' });
