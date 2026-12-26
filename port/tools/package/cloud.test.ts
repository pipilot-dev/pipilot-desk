// Cloud agents from end to end: a project and its chat go to a sandbox, the real agent works there, and what it did comes
// back. Only the cloud's API and the model are stand-ins (cloud-stand-in.ts).
import { afterEach, beforeAll, beforeEach, expect, mock, setDefaultTimeout, test } from 'bun:test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os, { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

import { PERSON, standIn, type Step } from './cloud-stand-in.ts';

setDefaultTimeout(60_000);
const root = join(import.meta.dir, '../../..');
const engine = join(root, 'extensions/builtin/pipilot/engine.js');

/** What the person answers, and what they were told. */
const person = { move: true as boolean, ticks: [] as string[], back: true, shown: [] as string[], offered: [] as string[] };
const told = (text: string, options?: { detail?: string }, ...choices: string[]) => { person.shown.push([text, options?.detail].filter(Boolean).join('\n')); return choices; };
class Emitter { listeners: (() => void)[] = []; event = (listener: () => void) => { this.listeners.push(listener); }; fire() { this.listeners.forEach(listener => listener()); } }
mock.module('vscode', () => ({
	default: {}, EventEmitter: Emitter, ThemeIcon: class { constructor(public id: string) {} }, ThemeColor: class {}, TreeItem: class { constructor(public label: string) {} }, TreeItemCollapsibleState: { Expanded: 2 }, ProgressLocation: { Notification: 1 }, Uri: { file: String },
	commands: { executeCommand: async () => {} }, env: {},
	workspace: { saveAll: async () => true },
	window: {
		createTreeView: () => ({ visible: false, onDidChangeVisibility() {}, dispose() {} }),
		showInformationMessage: async (text: string, options?: never, ...rest: string[]) => { const [go] = told(text, options, ...rest); return go && person.move ? go : undefined; },
		showWarningMessage: async (text: string, options?: never, ...rest: string[]) => { const [go] = told(text, options, ...rest); return person.back ? go : undefined; },
		showErrorMessage: async (text: string) => { person.shown.push(text); },
		showQuickPick: async (items: { label: string }[]) => { person.offered = items.map(({ label }) => label); return items.filter(({ label }) => person.ticks.includes(label)); },
		withProgress: (_options: object, work: (progress: object, cancel: object) => unknown) => work({ report() {} }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) }),
		showTextDocument: async () => {},
	},
}));
const load = createRequire(import.meta.url);
const extension = (name: string) => load(join(root, 'extensions/builtin/pipilot', name));
const Cloud = extension('cloud.js');
const Changes = extension('changes.js');
const ChatHost = extension('chat-host.js');
const { pack, unpack } = extension('archive.js');
const { applyResult, looksSecret } = extension('bundle.js');

let cloud: ReturnType<typeof standIn>;
let ide: Awaited<ReturnType<typeof computer>>;
let home: string;
const until = async (what: string, check: () => unknown) => { for (let i = 0; i < 320; i++) { if (check()) return; await Bun.sleep(25); } throw new Error(`Never happened: ${what}\n${JSON.stringify(ide?.chat.story.slice(-6))}\n${person.shown.join('\n')}`); };
const write = (folder: string, files: Record<string, string>) => { for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(folder, name)), { recursive: true }); writeFileSync(join(folder, name), text); } };

/** The person's computer: the extension's own parts around a real agent process. */
async function computer(project: string, stored: Record<string, unknown> = {}) {
	const chat = new ChatHost(() => {});
	const changes = new Changes(project, join(home, 'storage'));
	const child: ChildProcess = spawn(process.execPath, [engine, project], { cwd: project, env: { ...process.env, HOME: home, PIPILOT_API_ROOT: cloud.origin, PIPILOT_LLM_BASE: cloud.origin, PIPILOT_SUPABASE_URL: cloud.origin }, stdio: ['pipe', 'pipe', 'inherit'] });
	const say = (message: object) => { child.stdin!.write(`${JSON.stringify(message)}\n`); };
	let opened: (() => void) | undefined;
	const controller = new Cloud({
		context: { globalState: { get: (key: string, or: unknown) => stored[key] ?? or, update: async (key: string, value: unknown) => { stored[key] = value; } }, globalStorageUri: { fsPath: join(home, 'storage') } },
		root: project, changes, chat, output: { appendLine() {} }, engine: say, showChat: async () => {}, chatVisible: () => true, showChanges: async () => { await changes.list(); },
		openChat: (id?: string) => new Promise<void>(resolve => { chat.reset(); if (!id) { say({ type: 'newChat' }); resolve(); return; } opened = resolve; say({ type: 'open', id }); }),
	});
	createInterface({ input: child.stdout! }).on('line', line => {
		const message = JSON.parse(line);
		if (controller.receive(message)) return;
		if (message.type === 'account') controller.signedIn(message.signedIn === true);
		if (message.type === 'history') { chat.reset(message.events, message.title); opened?.(); return; }
		if (!controller.attached) chat.post(message);
	});
	say({ type: 'account' });
	await until('the cloud is known', () => controller.limits);
	return { chat, changes, cloud: controller, say, stored, project, close() { controller.dispose(); child.kill(); } };
}
const said = () => ide.chat.story.filter((event: { type: string }) => event.type === 'text').map((event: { text: string }) => event.text).join('\n');
const notices = () => ide.chat.story.filter((event: { type: string }) => event.type === 'notice').map((event: { text: string }) => event.text).join('\n');
const run = () => [...cloud.runs.values()][0];
const turns = () => new Set(cloud.seen.map(({ turn }) => turn)).size;
const settled = () => until('the cloud is done', () => run()?.status === 'idle' && !ide.chat.busy && ide.cloud.run?.status === 'idle');

const realHome = os.homedir;
beforeAll(() => { execFileSync(process.execPath, [join(root, 'port/tools/build/build-pipilot-engine')], { cwd: root }); });
beforeEach(async () => {
	home = mkdtempSync(join(tmpdir(), 'pp-home-'));
	os.homedir = () => home;
	Object.assign(person, { move: true, ticks: [], back: true, shown: [], offered: [] });
	cloud = standIn();
	write(home, { '.pipilot/credentials.json': JSON.stringify({ access_token: PERSON, expires_at: 4e9, user: {} }) });
	const project = join(home, 'my shop 100% ü');
	write(project, { 'index.html': '<h1>Shop</h1>\n', 'notes.txt': 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n', 'old.css': 'a{}\n', '.gitignore': 'dist/\n.env\n', '.env': 'KEY=hunter2\n', 'server.key': 'PRIVATE\n', '.env.example': 'KEY=\n', 'dist/big.js': 'x', 'node_modules/a/index.js': 'x', 'über/größe.txt': 'ä\n', [`${'deep/'.repeat(25)}file.txt`]: 'long name\n' });
	const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@localhost', ...args], { cwd: project });
	git('init', '-q');
	git('add', 'index.html', 'notes.txt');
	git('commit', '-qm', 'First');
	git('remote', 'add', 'origin', 'https://user:s3cret@example.com/shop.git');
	ide = await computer(project);
});
afterEach(() => { ide.close(); cloud.stop(); os.homedir = realHome; rmSync(home, { recursive: true, force: true }); });

test('a chat goes on in the cloud and its work comes back', async () => {
	cloud.control.model = said => ({ text: `Heard ${said}` });
	ide.say({ type: 'prompt', text: 'Remember the word plum' });
	await until('the first answer', () => said().includes('Heard Remember') && !ide.chat.busy);

	const edits: Step[] = [
		{ text: 'On it.', call: { name: 'write_file', input: { path: 'index.html', content: '<h1>Plum shop</h1>\n' } } },
		{ call: { name: 'write_file', input: { path: 'new/page.html', content: 'new\n' } } },
		{ call: { name: 'bash', input: { command: 'rm old.css && git log --oneline && git config --get remote.origin.url || echo no address; echo token=$PIPILOT_RUN_TOKEN.' } } },
		{ text: 'The shop is plum now.' },
	];
	cloud.control.model = (_said, after) => edits[after / 2];
	await ide.cloud.start({ text: 'Make the shop plum' });
	await settled();

	expect(person.offered.sort()).toEqual(['.env', 'server.key']);
	expect(said()).toContain('Heard Remember the word plum');
	expect(said()).toContain('The shop is plum now.');
	expect(ide.chat.story.filter((event: { type: string }) => event.type === 'user').map((event: { text: string }) => event.text)).toEqual(['Remember the word plum', 'Make the shop plum']);
	expect(ide.chat.story.filter((event: { type: string }) => event.type === 'toolResult').map((event: { text: string }) => event.text).join('\n')).toMatch(/First\nno address\ntoken=\./);
	expect(notices()).toContain('Stayed on this computer: server.key');

	// Nothing the person did not agree to left the computer, and the model there got the run's own token.
	const sent = unpack(run().archive);
	const names = [...sent.keys()] as string[];
	expect(names.filter(name => name.startsWith('project/') && !name.startsWith('project/.git/')).sort()).toEqual(['.env.example', '.gitignore', `${'deep/'.repeat(25)}file.txt`, 'index.html', 'notes.txt', 'old.css', 'über/größe.txt'].map(name => `project/${name}`).sort());
	for (const { data } of sent.values()) for (const secret of ['hunter2', 's3cret', PERSON, 'PRIVATE']) expect(data.includes(secret)).toBe(false);
	const there = cloud.seen.at(-1)!;
	expect(there.token).toBe(`Bearer ${run().token}`);
	expect(there.system).toContain('You are working in the cloud');
	expect(there.system).toContain('server.key');
	expect(there.tools.filter(name => name.startsWith('mcp__'))).toEqual([]);
	expect(JSON.stringify(there.messages)).toContain('Remember the word plum');
	// One prompt here and one there, however many steps each took.
	expect(turns()).toBe(2);

	// Nothing changes here until the person asks for it.
	expect(readFileSync(join(ide.project, 'index.html'), 'utf8')).toBe('<h1>Shop</h1>\n');
	// Meanwhile the person works on, too.
	writeFileSync(join(ide.project, 'mine.txt'), 'mine\n');
	await ide.cloud.bringBack();
	expect(readFileSync(join(ide.project, 'index.html'), 'utf8')).toBe('<h1>Plum shop</h1>\n');
	expect(readFileSync(join(ide.project, 'new/page.html'), 'utf8')).toBe('new\n');
	expect(existsSync(join(ide.project, 'old.css'))).toBe(false);
	expect(readFileSync(join(ide.project, 'mine.txt'), 'utf8')).toBe('mine\n');
	expect(notices()).toContain('Brought back 3 files');
	expect(ide.changes.files.map((file: { path: string }) => file.path).sort()).toEqual(['index.html', 'new/page.html', 'old.css']);
	expect(ide.cloud.run).toBeUndefined();
	expect(ide.cloud.about({ runId: run().runId, status: 'finished', minutes: 120 }).label).toBe('Brought back · 2 h');

	// The chat goes on here, knowing what was done there.
	expect(said()).toContain('The shop is plum now.');
	cloud.control.model = () => ({ text: 'Here again.' });
	ide.say({ type: 'prompt', text: 'Thanks' });
	await until('an answer here', () => said().includes('Here again.'));
	expect(cloud.seen.at(-1)!.token).toBe(`Bearer ${PERSON}`);
	expect(cloud.seen.at(-1)!.system).not.toContain('You are working in the cloud');
	expect(cloud.seen.at(-1)!.tools).toContain('mcp__pipilot__publish_instant');
	expect(cloud.seen.at(-1)!.tools).toContain('mcp__ide__preview');
	expect(JSON.stringify(cloud.seen.at(-1)!.messages)).toContain('Make the shop plum');
	// And one change can be undone like any other.
	await ide.changes.undo('index.html');
	expect(readFileSync(join(ide.project, 'index.html'), 'utf8')).toBe('<h1>Shop</h1>\n');
});

test('work in progress moves without being charged again', async () => {
	let release = () => {};
	const hold = new Promise<void>(resolve => { release = resolve; });
	cloud.control.model = (_said, after) => after === 0 ? { call: { name: 'write_file', input: { path: 'half.txt', content: 'half\n' } } } : { hold, text: 'never heard' };
	ide.say({ type: 'autoApprove', value: true });
	ide.say({ type: 'prompt', text: 'A long job' });
	await until('the first step', () => cloud.seen.length === 2);
	cloud.control.model = (_said, _after, { messages }) => ({ text: JSON.stringify(messages).includes('half.txt') ? 'Finished the other half.' : 'I know nothing.' });
	await ide.cloud.start();
	release();
	await settled();
	expect(said()).toContain('Finished the other half.');
	expect(turns()).toBe(1);
	expect(JSON.stringify(ide.chat.story)).not.toContain('pipilot-mode');
});

test('what waited here waits there, after the work under way', async () => {
	let hold: Promise<unknown> | undefined = new Promise(() => {});
	cloud.control.model = (said, after) => after ? { text: `Heard ${said}. ` } : { hold, call: { name: 'bash', input: { command: 'echo step' } } };
	ide.say({ type: 'autoApprove', value: true });
	ide.say({ type: 'prompt', text: 'First' });
	await until('the first step', () => cloud.seen.length === 1);
	ide.say({ type: 'prompt', text: 'Second' });
	await until('it waits', () => ide.chat.queued.length === 1);
	hold = undefined;
	let release = () => {};
	const slow = new Promise<void>(resolve => { release = resolve; });
	cloud.control.model = (said, after) => after ? { text: `Heard ${said}. ` } : { hold: said.includes('pipilot-mode') ? slow : undefined, call: { name: 'bash', input: { command: 'echo step' } } };
	await ide.cloud.start({ text: 'Third' });
	await until('both wait there', () => ide.chat.queued.length === 2);
	release();
	await settled();
	expect(ide.chat.story.filter((event: { type: string }) => event.type === 'user').map((event: { text: string }) => event.text)).toEqual(['First', 'Second', 'Third']);
	expect(ide.chat.queued).toEqual([]);
	// Three prompts, three charges: the first was charged here already.
	expect(turns()).toBe(3);
});

test('a ticked secret goes along', async () => {
	person.ticks = ['.env'];
	await ide.cloud.start({ text: 'Go' });
	await settled();
	expect(unpack(run().archive).get('project/.env').data.toString()).toBe('KEY=hunter2\n');
	expect([...unpack(run().archive).keys()]).not.toContain('project/server.key');
});

test('a question reaches the person, and the answer reaches the agent', async () => {
	cloud.control.model = (_said, after, { messages }) => after === 0 ? { call: { name: 'ask_user_question', input: { question: 'Which look?', options: [{ label: 'Warm' }, { label: 'Fresh' }] } } } : { text: `Chosen: ${messages.at(-1)!.content}` };
	await ide.cloud.start({ text: 'Style it' });
	await until('the question', () => ide.chat.story.some((event: { type: string }) => event.type === 'question') && ide.cloud.run.status === 'waiting');
	const { id } = ide.chat.story.find((event: { type: string }) => event.type === 'question');
	await ide.cloud.send({ type: 'answer', id, value: ['Warm'] });
	await settled();
	expect(said()).toMatch(/Chosen: .*Warm/);
});

test('a message whose answer is lost is sent once', async () => {
	await ide.cloud.start({ text: 'Go' });
	await settled();
	cloud.control.drop = ['send'];
	cloud.control.model = said => ({ text: `Heard ${said}.` });
	await ide.cloud.send({ type: 'prompt', text: 'More', mode: 'agent' });
	await until('the answer', () => said().includes('Heard More.'));
	await settled();
	expect(ide.chat.story.filter((event: { type: string; text?: string }) => event.type === 'user' && event.text === 'More').length).toBe(1);
	expect(turns()).toBe(2);
});

test('the agent there starts again where it stopped, on the same prompt', async () => {
	let hang = true;
	cloud.control.model = (said, after, { messages }): Step => {
		if (after === 0 && said.includes('Build')) return { call: { name: 'write_file', input: { path: 'part.txt', content: '1\n' } } };
		if (hang) return { hold: new Promise(() => {}) };
		return { text: `Went on: ${said.includes('interrupted')} ${JSON.stringify(messages).includes('part.txt')}` };
	};
	await ide.cloud.start({ text: 'Build it' });
	await until('the second step', () => cloud.seen.length === 2);
	hang = false;
	run().child!.kill('SIGKILL');
	await settled();
	expect(said()).toContain('Went on: true true');
	expect(turns()).toBe(1);
});

for (const [when, saved] of [['once it is in the saved chat', true], ['before it is', false]] as const) test(`a prompt survives a crash ${when}, and runs once`, async () => {
	cloud.control.model = said => ({ text: `Heard ${said}.` });
	await ide.cloud.start({ text: 'Go' });
	await settled();
	cloud.control.model = () => ({ hold: new Promise(() => {}) });
	await ide.cloud.send({ type: 'prompt', text: 'Paint it blue', mode: 'agent' });
	await until('it works on it', () => cloud.seen.length === 2);
	// A second one waits behind it.
	await ide.cloud.send({ type: 'prompt', text: 'Then sweep', mode: 'agent' });
	await until('the next waits', () => ide.chat.queued.length === 1);
	if (!saved) {
		// As if it had stopped a moment earlier.
		const [state, chat] = [join(run().home, '.pipilot/cloud-run.json'), join(run().home, '.pipilot/sessions', readdirSync(join(run().home, '.pipilot/sessions'))[0])];
		const { current } = JSON.parse(readFileSync(state, 'utf8'));
		const row = JSON.parse(readFileSync(chat, 'utf8'));
		writeFileSync(chat, JSON.stringify({ ...row, transcript: row.transcript.slice(0, current.after) }));
	}
	cloud.control.model = (said, _after, { messages }) => ({ text: `${JSON.stringify(messages).split('Paint it blue').length - 1} time, ${said.includes('interrupted') ? 'carried on' : said}. ` });
	run().child!.kill('SIGKILL');
	await until('both answers', () => said().includes('Then sweep.'));
	await settled();
	expect(said()).toContain(saved ? '1 time, carried on.' : '1 time, Paint it blue.');
	expect(cloud.seen.filter(({ said }) => said.includes('Then sweep')).length).toBe(1);
	// The restarted work goes on the charge it had.
	expect(cloud.seen[2].turn).toBe(cloud.seen[1].turn);
	expect(turns()).toBe(3);
	expect(ide.chat.story.filter((event: { type: string }) => event.type === 'user').map((event: { text: string }) => event.text)).toEqual(['Go', 'Paint it blue', 'Then sweep']);
	expect(ide.chat.queued).toEqual([]);
});

test('a weak connection costs time, not work', async () => {
	// Too random to shrink: several pieces.
	writeFileSync(join(ide.project, 'photo.bin'), randomBytes(3_500_000));
	cloud.control.drop = ['upload', 'upload', 'finish'];
	cloud.control.model = (_said, after) => after ? { text: 'Done.' } : { call: { name: 'write_file', input: { path: 'b.txt', content: 'b\n' } } };
	await ide.cloud.start({ text: 'Go' });
	await settled();
	expect(unpack(run().archive).get('project/photo.bin').data.equals(readFileSync(join(ide.project, 'photo.bin')))).toBe(true);
	await ide.cloud.bringBack();
	expect(cloud.control.drop).toEqual([]);
	expect(readFileSync(join(ide.project, 'b.txt'), 'utf8')).toBe('b\n');
});

test('the IDE can close and open again while the agent works', async () => {
	let release = () => {};
	const hold = new Promise<void>(resolve => { release = resolve; });
	cloud.control.model = (_said, after) => after === 0 ? { text: 'Starting. ', call: { name: 'write_file', input: { path: 'a.txt', content: 'a\n' } } } : { hold, text: 'All done.' };
	await ide.cloud.start({ text: 'Work' });
	await until('it works there', () => said().includes('Starting.'));
	const { stored, project } = ide;
	ide.close();
	release();
	await until('it is done alone', () => run().status === 'idle');
	ide = await computer(project, stored);
	expect(ide.cloud.run.runId).toBe(run().runId);
	await ide.cloud.open(ide.cloud.run);
	await until('everything it said', () => said().includes('All done.'));
	expect(said()).toBe('Starting. \nAll done.');
	await ide.cloud.bringBack();
	expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('a\n');
});

test('a deleted run gives way to the chat as it left, or a new one', async () => {
	cloud.control.model = said => ({ text: `Heard ${said}.` });
	await ide.cloud.start({ text: 'There' });
	await settled();
	await ide.cloud.remove(ide.cloud.run);
	expect([cloud.runs.size, ide.chat.story.length, ide.cloud.run]).toEqual([0, 0, undefined]);
	ide.say({ type: 'prompt', text: 'Here' });
	await until('an answer', () => said().includes('Heard Here.') && !ide.chat.busy);
	await ide.cloud.start({ text: 'There' });
	await settled();
	await ide.cloud.remove(ide.cloud.run);
	expect(said()).toBe('Heard Here.');
	expect(existsSync(join(ide.project, 'index.html'))).toBe(true);
});

test('nothing starts without the plan, the space or a yes', async () => {
	const none = async (reason: string) => { person.shown = []; await ide.cloud.start({ text: 'Go' }); expect(person.shown.join('\n')).toContain(reason); expect([...cloud.runs.keys()]).toEqual([]); expect(ide.cloud.run).toBeUndefined(); };
	const limits = { ...cloud.control.limits };
	for (const [change, reason] of [[{ allowed: false }, 'part of the Pilot plan'], [{ minutesUsed: 600 }, "used this month's"], [{ maxActiveRuns: 0 }, 'at a time'], [{ maxUploadBytes: 100 }, 'the cloud takes']] as const) {
		cloud.control.limits = { ...limits, ...change };
		await ide.cloud.refresh();
		await none(reason);
	}
	cloud.control.limits = limits;
	await ide.cloud.refresh();
	person.move = false;
	await none('Continue in the cloud?');
	expect(cloud.acts.some(({ act }) => act === 'create')).toBe(false);
});

test("the person's own edits are merged, marked or kept, never dropped", async () => {
	const project = mkdtempSync(join(home, 'merge-'));
	const lines = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';
	const base: Record<string, string> = { 'clean.txt': lines, 'clash.txt': lines, 'gone.txt': 'x\n', 'edited-gone.txt': 'x\n', 'deleted-here.txt': 'x\n', 'pic.bin': 'a\0b', 'same.txt': 'x\n' };
	write(project, { ...base, 'clean.txt': lines.replace('one', 'ONE'), 'clash.txt': lines.replace('four', 'mine'), 'edited-gone.txt': 'mine\n', 'pic.bin': 'm\0b', 'same.txt': 'both\n', 'both-new.txt': 'mine\n' });
	rmSync(join(project, 'deleted-here.txt'));
	const theirs = { 'clean.txt': lines.replace('seven', 'SEVEN'), 'clash.txt': lines.replace('four', 'theirs'), 'deleted-here.txt': 'theirs\n', 'pic.bin': 't\0b', 'same.txt': 'both\n', 'both-new.txt': 'theirs\n' };
	const changed = [...Object.keys(theirs).map(path => ({ path, status: 'M' })), { path: 'gone.txt', status: 'D' }, { path: 'edited-gone.txt', status: 'D' }];
	const archive = join(home, 'r.tar.gz');
	await pack(archive, [...Object.entries(theirs).map(([name, data]) => ({ name: `files/${name}`, data })), { name: 'result.json', data: JSON.stringify({ version: 1, changed }) }]);
	const { report } = await applyResult({ root: project, archive: readFileSync(archive), folder: home, recorded: async (file: string) => file in base ? Buffer.from(base[file]) : undefined });
	const read = (name: string) => readFileSync(join(project, name), 'utf8');
	expect(read('clean.txt')).toBe(lines.replace('one', 'ONE').replace('seven', 'SEVEN'));
	expect(read('clash.txt')).toContain('<<<<<<< Yours\nmine\n=======\ntheirs\n>>>>>>> Cloud');
	expect([read('edited-gone.txt'), read('pic.bin'), read('pic.cloud.bin'), read('both-new.txt'), read('both-new.cloud.txt'), read('deleted-here.cloud.txt')]).toEqual(['mine\n', 'm\0b', 't\0b', 'mine\n', 'theirs\n', 'theirs\n']);
	expect(existsSync(join(project, 'gone.txt'))).toBe(false);
	expect(report).toEqual({ changed: ['gone.txt'], merged: ['clean.txt'], conflicts: ['clash.txt'], kept: ['edited-gone.txt'], beside: ['deleted-here.cloud.txt', 'pic.cloud.bin', 'both-new.cloud.txt'], refused: [] });
});

test('nothing that comes back can leave the project or reach its Git settings', async () => {
	const project = mkdtempSync(join(home, 'safe-'));
	mkdirSync(join(home, 'outside'));
	symlinkSync(join(home, 'outside'), join(project, 'link'));
	symlinkSync(join(home, 'outside', 'target'), join(project, 'file-link'));
	const names = ['../evil', '/etc/evil', 'a/../../evil', '.git/hooks/pre-commit', '.GIT/config', '.git./config', 'GIT~1/config', 'sub/.git/config', 'link/evil', 'file-link', 'a\\..\\evil', 'C:evil', 'a//b', '', 'x\0y'];
	const archive = join(home, 'r.tar.gz');
	await pack(archive, [...names.filter(name => name && !name.includes('\0')).map(name => ({ name: `files/${name}`, data: 'evil' })), { name: 'result.json', data: JSON.stringify({ version: 1, changed: names.map(path => ({ path, status: 'A' })) }) }]);
	const { report } = await applyResult({ root: project, archive: readFileSync(archive), folder: home, recorded: async () => undefined });
	expect(report.refused).toEqual(names);
	expect(readdirSync(project).sort()).toEqual(['file-link', 'link']);
	expect(readdirSync(join(home, 'outside'))).toEqual([]);
});

test('names that hold secrets are known', () => {
	for (const name of ['.env', 'a/.env.local', '.env.production', 'certs/site.pem', 'id_ed25519', '.npmrc', 'service-account.json', 'serviceAccountKey.json', 'terraform.tfvars']) expect(looksSecret(name), name).toBe(true);
	for (const name of ['.env.example', '.env.sample', 'src/key.ts', 'environment.ts', 'id_rsa.pub', 'package.json', 'keys.md']) expect(looksSecret(name), name).toBe(false);
});

test('system tar reads the archives, and ours reads its', async () => {
	const folder = mkdtempSync(join(home, 'tar-'));
	const long = `${'long name/'.repeat(30)}ü.txt`;
	const archive = join(folder, 'a.tar.gz');
	write(folder, { 'tool.sh': 'hi' });
	await pack(archive, [{ name: long, data: 'text' }, { name: 'run.sh', file: join(folder, 'tool.sh'), run: true }, { name: 'l', link: 'run.sh' }]);
	mkdirSync(join(folder, 'out'));
	execFileSync('tar', ['xzf', archive, '-C', join(folder, 'out')]);
	expect(readFileSync(join(folder, 'out', long), 'utf8')).toBe('text');
	expect(statSync(join(folder, 'out/run.sh')).mode & 0o111).toBe(0o111);
	expect(readFileSync(join(folder, 'out/l'), 'utf8')).toBe('hi');
	for (const format of ['gnu', 'pax', 'ustar']) {
		execFileSync('tar', ['czf', join(folder, 'b.tar.gz'), `--format=${format}`, '-C', join(folder, 'out'), 'run.sh', 'l', ...(format === 'ustar' ? [] : [long])]);
		const files = unpack(readFileSync(join(folder, 'b.tar.gz')));
		expect([...files.keys()]).toEqual(['run.sh', ...(format === 'ustar' ? [] : [long])]);
		expect(files.get('run.sh')).toMatchObject({ run: true });
	}
});
