// The Welcome tab: a project started from an idea, its first message, what comes from other editors and which page opens.
import { afterAll, expect, mock, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const base = mkdtempSync(join(tmpdir(), 'pipilot-home-'));
afterAll(() => rmSync(base, { recursive: true }));
const extension = join(import.meta.dir, '../../../extensions/builtin/pipilot');
const ran: any[][] = [];
const window = { trusted: true, tabs: 0, receive: undefined as any, panels: 0, granted: undefined as any, asleep: [] as any[], closed: [] as any[], wake: undefined as any };
const settings: Record<string, any> = {};
const event = () => ({ dispose() {} });
mock.module('vscode', () => {
	const uri = (path: string) => ({ fsPath: path, toString: () => path });
	return {
		Uri: { file: uri, joinPath: (from: any, ...parts: string[]) => uri(join(from.fsPath, ...parts)), parse: uri }, ViewColumn: { Active: -1 }, ConfigurationTarget: { Global: 1 },
		commands: { registerCommand: event, executeCommand: async (...call: any[]) => { ran.push(call); return call[0] === '_pipilot.recentFolders' ? [join(base, 'known')] : undefined; } },
		env: { openExternal() {}, clipboard: { writeText() {} } },
		window: {
			tabGroups: { get all() { return [{ tabs: window.asleep.length ? window.asleep : Array(window.tabs) }]; }, close: async (tabs: any[]) => { window.closed.push(...tabs); return true; } }, registerWebviewPanelSerializer: (_: string, { deserializeWebviewPanel }: any) => { window.wake = deserializeWebviewPanel; return event(); },
			createWebviewPanel: () => { window.panels++; return { webview: { asWebviewUri: (at: any) => at, onDidReceiveMessage: (heard: any) => { window.receive = heard; }, postMessage: (message: any) => { said.push(message); } }, onDidDispose: event, onDidChangeViewState: event, reveal() {}, visible: true }; },
		},
		workspace: { get isTrusted() { return window.trusted; }, onDidChangeConfiguration: event, onDidGrantWorkspaceTrust: (go: any) => { window.granted = go; return event(); }, getConfiguration: (section?: string) => ({ get: (key: string) => settings[section ? `${section}.${key}` : key], update: async (key: string, value: any) => { settings[section ? `${section}.${key}` : key] = value; } }) },
	};
});
const { createHome, cleanName, editorsHere, freeFolder, readSettings } = require(join(extension, 'home.js'));
let said: any[] = [];
const chosen: string[] = [];
const kept = new Map<string, any>();
function open(root?: string, fresh = false) {
	if (fresh) kept.clear();
	said = []; ran.length = 0; window.panels = 0; window.receive = window.granted = undefined;
	const begun: any[] = [];
	const home = createHome({ globalStorageUri: { fsPath: join(base, 'storage') }, subscriptions: [], globalState: { get: (key: string, other: any) => kept.get(key) ?? other, update: async (key: string, value: any) => { kept.set(key, value); } } }, { root, models: { page: async () => ({ list: [], providers: [] }), choose: async (id: string) => { chosen.push(id); } }, account: () => ({ signedIn: true }), send() {}, begin: async (message: any) => { begun.push(message); }, output: { append() {}, appendLine() {} } });
	return { home, begun, view: () => said.findLast(message => message.type === 'state')?.view, tell: (message: any) => window.receive(message) };
}

test('an idea gets its own folder, and its message waits there', async () => {
	const first = open(undefined, true);
	await first.home.start();
	expect(window.panels).toBe(1);
	const parent = join(base, 'made');
	mkdirSync(join(parent, 'barber'), { recursive: true });
	writeFileSync(join(parent, 'barber/keep.txt'), 'mine');
	await first.tell({ type: 'build', text: 'A barber app', images: [{ type: 'image/jpeg', data: 'eA==' }], parent, name: 'barber', own: 'kilo|kilo-auto/free' });
	expect(chosen).toEqual(['kilo|kilo-auto/free']);
	const folder = join(parent, 'barber-2');
	expect(readdirSync(folder)).toEqual([]);
	expect(ran.find(([name]) => name === '_pipilot.trustNewFolder')).toEqual(['_pipilot.trustNewFolder', folder]);
	expect(ran.at(-1)![0]).toBe('vscode.openFolder');
	expect(ran.at(-1)![1].fsPath).toBe(folder);

	// Another folder does not get it.
	const other = open(join(base, 'made/barber'));
	await other.home.start();
	expect(other.begun).toEqual([]);
	// Its own folder gets it once, also when trust is given only then.
	window.trusted = false;
	const there = open(folder);
	await there.home.start();
	expect(there.begun).toEqual([]);
	window.trusted = true;
	await window.granted();
	expect(there.begun).toHaveLength(1);
	expect(there.begun[0]).toMatchObject({ text: 'A barber app', free: false, images: [{ type: 'image/jpeg', data: 'eA==' }] });
	expect(existsSync(join(base, 'storage/first-message.json'))).toBe(false);
	const again = open(folder);
	await again.home.start();
	expect(again.begun).toEqual([]);
});

test('a folder that has files is built in, and is not trusted by itself', async () => {
	const { home, tell } = open();
	home.open();
	const folder = join(base, 'made/barber');
	await tell({ type: 'build', text: 'Add a page', existing: folder });
	expect(ran.some(([name]) => name === '_pipilot.trustNewFolder')).toBe(false);
	expect(ran.at(-1)![1].fsPath).toBe(folder);
	expect(readFileSync(join(folder, 'keep.txt'), 'utf8')).toBe('mine');
	await tell({ type: 'build', text: 'Go', parent: 'not/absolute', name: 'x' });
	expect(said.at(-1)).toMatchObject({ type: 'failed' });
	// The page opens no project it was not given, and runs no other command.
	ran.length = 0;
	await tell({ type: 'openRecent', path: '/etc' });
	await tell({ type: 'command', command: 'workbench.action.quit' });
	expect(ran.map(([name]) => name)).toEqual(['_pipilot.recentFolders']);
});

test('the set-up opens on the first start, the news after an update, and then the start page', async () => {
	rmSync(join(base, 'storage/first-message.json'), { force: true });
	const first = open(undefined, true);
	await first.home.start(); await first.tell({ type: 'ready' });
	expect(first.view()).toBe('setup');
	await first.tell({ type: 'setUpDone' });
	const next = open();
	await next.home.start(); await next.tell({ type: 'ready' });
	expect(next.view()).toBe('home');
	window.tabs = 2;
	await open().home.start();
	expect(window.panels).toBe(0);
	await open(base).home.start();
	expect(window.panels).toBe(0);
	kept.set('home.news', 'an earlier version');
	const updated = open(base);
	await updated.home.start(); await updated.tell({ type: 'ready' });
	expect(updated.view()).toBe('news');
	window.tabs = 0;
	settings['pipilot.welcome'] = false;
	await open(undefined, true).home.start();
	expect(window.panels).toBe(0);
	delete settings['pipilot.welcome'];
});

test('folder names suit every system', () => {
	expect(cleanName(' my: app/.. ')).toBe('my- app-');
	expect(cleanName('../..')).toBe('-');
	for (const name of ['', '..', 'con', 'LPT1.txt']) expect(cleanName(name)).toBeUndefined();
	mkdirSync(join(base, 'free/empty'), { recursive: true });
	expect(basename(freeFolder(join(base, 'free'), 'empty'))).toBe('empty');
});

test('from another editor only the settings of writing come along', () => {
	mkdirSync(join(base, 'config/Cursor/User'), { recursive: true });
	writeFileSync(join(base, 'config/Cursor/User/settings.json'), '{\n// mine\n"editor.fontSize": 15, "editor.fontFamily": "A // B", /* x */ "http.proxy": "http://a", "terminal.integrated.shell.linux": "/bin/evil",\n}');
	expect(editorsHere(join(base, 'config'))).toEqual([{ name: 'Cursor', settings: [['editor.fontSize', 15], ['editor.fontFamily', 'A // B']] }]);
	expect(editorsHere(join(base, 'nowhere'))).toEqual([]);
	expect(readSettings(join(base, 'config/Cursor/User/settings.json'))['editor.fontSize']).toBe(15);
});

test('the news are for this version, and what the page offers exists', () => {
	const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
	const manifest = read(join(extension, 'package.json')), news = read(join(extension, 'media/news.json'));
	const product = read(join(import.meta.dir, '../../product.json'));
	expect(news[0].id.endsWith(`.${product.release}`)).toBe(true);
	const known = new Set(manifest.contributes.commands.map(({ command }: any) => command));
	const page = readFileSync(join(extension, 'media/home.js'), 'utf8'), allowed = readFileSync(join(extension, 'home.js'), 'utf8').match(/COMMANDS = new Set\(\[(.*)\]\)/)![1];
	const offered = [...page.matchAll(/command: '([^']+)'/g)].map(([, command]) => command).concat(news.flatMap(({ items }: any) => items.map(({ command }: any) => command).filter(Boolean)));
	for (const command of offered) {
		expect(allowed).toContain(`'${command}'`);
		if (command.startsWith('pipilot.') && !command.endsWith('.focus')) expect([command, known.has(command)]).toEqual([command, true]);
	}
});

test('a Welcome tab from the last session makes room for the fresh one, which stays', async () => {
	const old = { input: { viewType: 'mainThreadWebview-pipilot.home' } };
	window.asleep = [old, { input: { viewType: 'mainThreadWebview-other' } }, { input: undefined }];
	delete settings['pipilot.welcome'];
	const page = open(undefined, true);
	await page.home.start();
	expect(window.closed).toEqual([old]);
	expect(window.panels).toBe(1);
	let gone = false;
	await window.wake({ webview: {}, dispose() { gone = true; } });
	expect(gone).toBe(true);
	await page.tell({ type: 'ready' });
	expect(page.view()).toBe('setup');
	window.asleep = [];
});
