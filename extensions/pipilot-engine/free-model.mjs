// The free AI in the browser as the model of PiPilot's own agent. It takes the agent's model calls
// (`globalThis.pipilotModelFetch` in main.mjs), so tools, questions, modes and the chat stay as they are, and nothing of
// it is charged.
import fs from 'node:fs';
import path from 'node:path';
import freeAi from '../builtin/pipilot/free-ai.js';

const { cut, results, steps, textOf, wordsOf } = freeAi;
/** Not offered: the first have blocks of their own in the free AI's format, the others only serve the agent itself. */
const OWN_BLOCK = new Set(['bash', 'read_file', 'write_file', 'edit_file', 'multi_edit', 'delete_file']);
const LEFT_OUT = new Set(['config', 'tool_search', 'enter_plan_mode', 'exit_plan_mode', 'notebook_edit']);

/** One answer as the stream the agent's client reads. */
const reply = (content, calls = []) => new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content, ...calls.length && { tool_calls: calls.map(({ id, name, input }, index) => ({ index, id, type: 'function', function: { name, arguments: JSON.stringify(input) } })) } }, finish_reason: calls.length ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
const blocksOf = ({ content }) => typeof content === 'string' ? [{ type: 'text', text: content }] : content ?? [];
const said = message => blocksOf(message).filter(({ type }) => type === 'text').map(({ text }) => text).join('\n');
const pictures = messages => messages.flatMap(blocksOf).map(({ image_url }) => /^data:(image\/[\w+.-]+);base64,(.+)$/s.exec(image_url?.url ?? '')).filter(Boolean).map(([, type, data]) => ({ type, data }));

/** The tools in a few lines each: the full description of thirty tools would fill the message. */
function describe(tools) {
	const names = new Map();
	const lines = tools.filter(({ function: { name } }) => !OWN_BLOCK.has(name) && !LEFT_OUT.has(name)).map(({ function: { name, description, parameters } }) => {
		const short = name.replace(/^mcp__(ide|pipilot|pipilot_account)__/, '');
		const own = names.has(short) ? name : short;
		names.set(own, name);
		const wanted = parameters?.required ?? [];
		const fields = Object.entries(parameters?.properties ?? {}).filter(([key]) => key !== 'title').sort(([a], [b]) => wanted.includes(b) - wanted.includes(a)).slice(0, 9);
		const about = description.replace(/\s+/g, ' ').trim();
		return { own, words: `${own}(${fields.map(([key, { enum: choices, type }]) => `${key}${wanted.includes(key) ? '' : '?'}${choices ? `: ${choices.join('|')}` : type && type !== 'string' ? `: ${type}` : ''}`).join(', ')})`, about, ide: name.startsWith('mcp__ide__') };
	});
	return { names, text: lines.map(({ words, about, ide }) => `- ${words}: ${cut(about, ide ? 420 : 110, '…').replace('\n…', '…')}`).join('\n') };
}

/** What is longer goes in a PDF beside the message. Code does not: edits need its spaces, which a PDF loses. */
const LONG = 5000;

/** A conversation with the free AI. `ask` puts a message in its box, for the person to send, and resolves with the answer. */
export class FreeModel {
	constructor({ cwd, ask }) {
		Object.assign(this, { cwd, ask, titles: new Map(), done: [], said: [], touched: [], problems: [], unread: [], long: [], size: 0, rounds: 0, next: 1, compactAt: 50_000 });
	}
	/** Values of the project's .env files, which a command or a search can print. */
	secrets() {
		try { return fs.readdirSync(this.cwd).filter(name => /^\.env/.test(name) && freeAi.SECRET.test(name)).flatMap(name => fs.readFileSync(path.join(this.cwd, name), 'utf8').split('\n')).map(line => /^[^#=]+=\s*(["']?)(.{8,}?)\1\s*$/.exec(line)?.[2]).filter(Boolean); } catch { return []; }
	}
	hide(text) { for (const value of this.secrets()) text = text.replaceAll(value, '(hidden)'); return text; }

	/** Puts a long text in a PDF that goes along, and says so in the message. */
	beside(name, text, sample) { this.long.push({ name, text }); return `The whole text is in the attached ${name}. ${sample}`; }

	/** What the tools gave, as parts of the next message. */
	partsOf(messages) {
		const parts = [];
		for (const message of messages.filter(({ role }) => role === 'tool')) {
			const { title = 'RESULT', name, quiet } = this.titles.get(message.tool_call_id) ?? {};
			let text = said(message);
			const failed = /^(Error|Permission denied|The user declined|Command exited with code|Not allowed)/i.test(text);
			if (quiet && !failed) continue;
			if (!/^(FILE|look|grep|glob|list_files)/.test(title)) this.done.push(`${cut(title, 160, '…')}${failed ? ' (failed)' : ''}`);
			// The numbers before its lines would end up in the edits.
			if (name === 'read_file') text = text.replace(/^ *\d+\t/gm, '');
			// That it worked needs no words.
			if (/^(write_file|multi_edit|delete_file)$/.test(name) && !failed) text = '';
			text = this.hide(text);
			if (name !== 'read_file' && text.length > LONG) text = this.beside(`result-${this.next++}.pdf`, `${title}\n\n${text}`, name === 'bash' ? `Its end:\n${text.slice(-1500)}` : `Its beginning:\n${text.slice(0, 1200)}`);
			parts.push({ title: failed ? title.replace(/^(WROTE|CHANGED|DELETED|FILE)/, 'NOT DONE:') : title, text, tail: name === 'bash' });
		}
		if (this.problems.length) parts.push({ title: 'NOT DONE', text: this.problems.join('\n') });
		for (const name of this.unread) parts.push({ title: `FILE ${name} as it is now`, text: textOf(this.cwd, name) ?? '' });
		this.problems = []; this.unread = [];
		return parts;
	}
	/** A long conversation made short, so that a new one can go on. It costs no message there, and cannot misremember. */
	progress() {
		const words = this.said.slice(-4).map(text => cut(text, 700, '…')).filter(Boolean);
		return [`This goes on from an earlier conversation of ${this.rounds} rounds. The files are as they are now, with everything below done.`,
			this.done.length && `Done:\n${[...new Set(this.done)].slice(-40).map(line => `- ${line}`).join('\n')}`, words.length && `Your last answers:\n${words.map(text => `> ${text.replace(/\n/g, '\n> ')}`).join('\n\n')}`].filter(Boolean).join('\n\n');
	}

	async answer(body) {
		// The agent shortens its own copy of a long conversation with a call that has no tools.
		if (!body.tools?.length) return reply(this.progress());
		const { messages } = body;
		const last = messages.findLastIndex(({ role }) => role === 'assistant');
		const news = messages.slice(last + 1);
		// Pictures from tools come in a message of the agent's; the others are the person's.
		const own = news.filter(message => message.role === 'user' && !said(message).startsWith('Attached file content from the tools above:'));
		// One before it was stopped: only the last counts.
		let request = own.length ? said(own.at(-1)) : '', images = pictures(news), parts = this.partsOf(news), content = '';
		if (request.length > LONG) request = `${this.beside('request.pdf', request, 'Read it first: it is what I ask for. It begins:')}\n${request.slice(0, 1500)}\n\n${/<pipilot-mode>.*<\/pipilot-mode>$/s.exec(request)?.[0] ?? ''}`.trim();
		if (request) this.request = request;
		for (;;) {
			let answer = this.primed;
			this.primed = undefined;
			if (!answer) {
				const { names, text } = describe(body.tools);
				this.names = names;
				const long = this.size / 4 > this.compactAt;
				if (!this.rounds || long) {
					const before = messages.slice(1, last + 1).filter(({ role }) => role !== 'tool').slice(-6).map(message => `${message.role === 'user' ? 'Me' : 'You'}: ${cut(said(message), 700, '…')}`).filter(line => line.length > 6);
					const progress = [this.rounds ? this.progress() : before.length && `EARLIER IN THIS CHAT\n${before.join('\n')}`, parts.length && `WHAT CAME OF THE LAST ROUND\n${cut(results(parts, ' '), 2500)}`].filter(Boolean).join('\n\n');
					if (long) this.size = 0;
					answer = await this.ask({ first: true, again: long, about: { request: this.request, tools: text, progress, files: this.touched.toReversed().slice(0, 12) }, images, long: this.long.splice(0) });
				} else answer = await this.ask({ text: results(parts, request), images, long: this.long.splice(0) });
			}
			if (!answer) throw Object.assign(new Error('Stopped'), { name: 'AbortError' });
			this.rounds++;
			this.size = answer.size || this.size + answer.text.length;
			const words = wordsOf(answer.text);
			this.said.push(words);
			content = [content, words].filter(Boolean).join('\n\n');
			const { calls, problems, unread } = steps(this.cwd, answer.text, this.names);
			for (const call of calls) {
				call.id = `free_${Date.now().toString(36)}_${this.next++}`;
				this.titles.set(call.id, call);
				if (/^(write_file|multi_edit)$/.test(call.name)) this.touched = [...this.touched.filter(name => name !== call.input.path), call.input.path];
			}
			Object.assign(this, { problems, unread });
			if (calls.length || !problems.length) return reply(content, calls);
			// Nothing in it could be done: it is told why at once.
			request = ''; images = []; parts = this.partsOf([]);
		}
	}
}
