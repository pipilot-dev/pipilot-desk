// The browser tab's rules: which addresses open, and which sites PiPilot may use without the person's word.
import { afterAll, expect, mock, test } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dir, '../../..');
type Message = { type: string; id?: number; text?: string; url?: string; kind?: string; request?: { action: string; url?: string } };
/** The tab's toolbar, as far as these rules reach it: it goes where it is told and answers with where it is. */
let landsOn: string | undefined;
const used: string[] = [];
/** What the toolbars were told, the last toolbar's own messages, and what reached the chat. */
const posted: Message[] = [];
let fromToolbar: (message: object) => void;
const chat: { text?: string; picture?: string; question?: string }[] = [];
const project = mkdtempSync(join(tmpdir(), 'pipilot-browser-'));
afterAll(() => rmSync(project, { recursive: true }));
function panel() {
	const listeners: ((message: object) => void)[] = [];
	const say = (message: object) => listeners.forEach(listener => listener(message));
	fromToolbar = say;
	return {
		visible: true, active: true, title: '', reveal() {}, dispose() {}, onDidChangeViewState() {}, onDidDispose() {},
		webview: {
			cspSource: '', html: '', asWebviewUri: String, onDidReceiveMessage: (listener: (message: object) => void) => { listeners.push(listener); queueMicrotask(() => say({ type: 'ready' })); },
			postMessage(message: Message) {
				posted.push(message);
				if (message.type !== 'use') return;
				used.push(message.request!.action);
				say({ type: 'used', id: message.id, value: { url: landsOn ?? message.request!.url, text: 'the page' } });
			},
		},
	};
}
const stored = new Map<string, unknown>();
mock.module('vscode', () => ({ default: {}, Uri: { file: String, joinPath: (...parts: unknown[]) => parts.join('/') }, ViewColumn: { Active: -1 }, window: { createWebviewPanel: panel, visibleTextEditors: [] }, env: {}, workspace: { workspaceFolders: [{ uri: { scheme: 'file', fsPath: project } }], findFiles: async () => [], asRelativePath: String } }));
const { createBrowser, pageOf, toUrl, isLocal } = createRequire(import.meta.url)(join(root, 'extensions/builtin/pipilot/browser.js'));
const browser = () => createBrowser({ globalState: { get: (key: string, or: unknown) => stored.get(key) ?? or, update: async (key: string, value: unknown) => { stored.set(key, value); } } }, { app: () => undefined, kill() {}, toChat: (what: object) => chat.push(what) });

test('addresses open as people type them, and words are searched for', () => {
	const cases = {
		'localhost:3000': 'http://localhost:3000/', '0.0.0.0:5173/a': 'http://localhost:5173/a', '127.0.0.1:80': 'http://127.0.0.1/', 'pipilot.dev': 'https://pipilot.dev/', 'pipilot.dev/docs?x=1': 'https://pipilot.dev/docs?x=1',
		'http://a.b/c': 'http://a.b/c', 'myhost:8080': 'https://myhost:8080/', 'honey recipes': 'https://duckduckgo.com/?q=honey%20recipes', honey: 'https://duckduckgo.com/?q=honey', 'what is 1.5': 'https://duckduckgo.com/?q=what%20is%201.5',
	};
	for (const [typed, url] of Object.entries(cases)) expect(toUrl(typed).href, typed).toBe(url);
	for (const typed of ['', '  ', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'command:pipilot.signOut']) expect(() => toUrl(typed), typed).toThrow();
});

test('a page of the project opens by its file, served on this computer, and nothing outside it does', async () => {
	const own = join(project, 'My site');
	mkdirSync(join(own, 'a b'), { recursive: true });
	for (const file of ['index.html', 'a b/x.html']) writeFileSync(join(own, file), '<h1>hi</h1>');
	writeFileSync(join(project, 'outside.html'), '');
	expect(['index.html', './index.html', join(own, 'index.html'), pathToFileURL(join(own, 'a b/x.html')).href, 'a b/x.html?y=1'].map(address => pageOf(own, address))).toEqual(['index.html', 'index.html', 'index.html', 'a%20b/x.html', 'a%20b/x.html']);
	for (const address of ['../outside.html', join(project, 'outside.html'), 'gone.html', 'https://a.b/index.html', 'index', '']) expect(pageOf(own, address), address).toBeUndefined();
	const started: string[] = [];
	const { use } = createBrowser({ globalState: { get: (_: string, or: unknown) => or, update: async () => {} } }, { app: () => undefined, files: async (root: string) => { started.push(root); return { child: { once() {} }, url: 'http://127.0.0.1:9' }; }, kill() {}, toChat() {} });
	expect(await use(own, { action: 'open', url: 'index.html' })).toEqual({ url: 'http://127.0.0.1:9/index.html', text: 'the page' });
	await use(own, { action: 'open', url: 'a b/x.html' });
	expect(started.length).toBe(1);
});

test('only this computer counts as local', () => {
	for (const url of ['http://localhost:3000/', 'https://app.localhost/', 'http://127.0.0.1:1/', 'http://[::1]:3000/']) expect(isLocal(url), url).toBe(true);
	for (const url of ['http://localhost.evil.com/', 'http://127.0.0.1.evil.com/', 'http://localhost@evil.com/', 'https://192.168.1.4/', 'file:///x', 'nonsense']) expect(isLocal(url), url).toBe(false);
});

test('PiPilot uses the person\'s own pages freely and asks before any other site', async () => {
	const { use } = browser();
	expect((await use('/p', { action: 'open', url: 'localhost:3000' })).text).toBe('the page');
	used.length = 0;
	expect(await use('/p', { action: 'open', url: 'https://bank.example/pay' })).toEqual({ needs: 'bank.example' });
	expect(used).toEqual([]);
	expect(await use('/p', { action: 'open', url: 'https://bank.example/pay', allow: 'bank.example' })).toEqual({ url: 'https://bank.example/pay', text: 'the page', foreign: true });
	// The word covers its www. form, and no other site.
	expect((await use('/p', { action: 'open', url: 'https://www.bank.example/' })).foreign).toBe(true);
	expect(await use('/p', { action: 'open', url: 'https://bank.example.evil.com/' })).toEqual({ needs: 'bank.example.evil.com' });
});

test('a press that leads to another site shows nothing of it before the person says so', async () => {
	const { use } = browser();
	await use('/p', { action: 'open', url: 'localhost:3000' });
	landsOn = 'https://mail.example/inbox';
	expect(await use('/p', { action: 'tap' })).toEqual({ needs: 'mail.example', then: 'screen' });
	landsOn = undefined;
});

/** Sends one message of the toolbar and waits for what it is told. */
async function told(message: object) {
	posted.length = chat.length = 0;
	fromToolbar(message);
	for (let tries = 0; tries < 100; tries++) { const answer = posted.find(({ type }) => type === 'told'); if (answer) return answer.text; await Bun.sleep(5); }
}
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(20)]);

test('Free AI opens once, and the text for it waits in its box', async () => {
	const { freeAi } = browser();
	posted.length = 0;
	freeAi({ kind: 'voice' });
	await Bun.sleep(1);
	expect(posted.filter(({ type }) => type === 'load').map(({ url }) => url)).toEqual(['https://duck.ai/chat']);
	expect(posted.at(-1)).toEqual({ type: 'free', kind: 'voice', text: '', back: false, fresh: false, files: [], auto: false });
	posted.length = 0;
	freeAi({ text: 'my code' });
	await Bun.sleep(1);
	expect(posted).toEqual([{ type: 'free', kind: 'chat', text: 'my code', back: true, fresh: false, files: [], auto: false }]);
	// The chat asked: the answer goes back under its question, and a later one under the question asked there.
	posted.length = 0;
	await freeAi({ about: { request: 'Fix the cart' } });
	await Bun.sleep(1);
	expect(posted[0].text).toStartWith('[PiPilot project format]\n');
	expect(posted[0].text).toEndWith('MY REQUEST:\nFix the cart');
	expect(await told({ type: 'text', what: 'answer', text: 'Sum the prices.', ai: true })).toBe('Put in the chat');
	expect(chat).toEqual([{ question: 'Fix the cart', text: 'Sum the prices.', size: 0 }]);
	await told({ type: 'text', what: 'answer', text: 'Use reduce.', question: '[PiPilot project format]\nYou are\n\nMY REQUEST:\nHow?', ai: true });
	expect(chat).toEqual([{ question: 'How?', text: 'Use reduce.', size: 0 }]);
});

test('text and pictures of a page reach the chat, and nothing else passes as a picture', async () => {
	browser().newTab();
	expect(await told({ type: 'text', what: 'answer', text: 'Use a servo.', ai: true, url: 'https://duck.ai/chat' })).toBe('Added to the chat');
	expect(chat).toEqual([{ text: 'An answer from Duck.ai:\n\nUse a servo.\n' }]);
	expect(await told({ type: 'image', data: `data:image/png;base64,${PNG.toString('base64')}` })).toBe('Added to the chat');
	expect(chat[0].picture).toStartWith('data:image/png;base64,iVBOR');
	for (const bad of [{ data: 'data:text/html;base64,AAAA' }, { src: 'http://a.b/c.png' }, { src: 'file:///etc/passwd' }, { src: 'https://localhost:3000/a.png' }]) {
		expect(await told({ type: 'image', ...bad })).toBe('This picture could not be read.');
		expect(chat).toEqual([]);
	}
});

test('a downloaded file reaches the chat as a picture, as text or as a copy in the project', async () => {
	browser().newTab();
	const file = (name: string, data: string | Buffer) => { const path = join(project, name); writeFileSync(path, data); return path; };
	expect(await told({ type: 'file', path: file('photo', PNG) })).toBe('Added to the chat');
	expect(chat[0].picture).toStartWith('data:image/png;base64,');
	expect(await told({ type: 'file', path: file('notes.md', 'a\n```\nb\n```') })).toBe('Added to the chat');
	expect(chat).toEqual([{ text: 'notes.md:\n````md\na\n```\nb\n```\n````\n' }]);
	const pdf = file('report.pdf', Buffer.from([37, 80, 68, 70, 0, 255]));
	expect(await told({ type: 'file', path: pdf })).toBe('Copied to downloads/report.pdf');
	expect(chat).toEqual([{ text: '@downloads/report.pdf ' }]);
	expect(await told({ type: 'file', path: pdf })).toBe('Copied to downloads/report (1).pdf');
	expect(readFileSync(join(project, 'downloads/report (1).pdf'))).toEqual(readFileSync(pdf));
	expect(await told({ type: 'file', path: join(project, 'gone.zip') })).toContain('ENOENT');
});

test('PiPilot\'s own website is signed in once, and no other address gets a code', async () => {
	let codes = 0;
	const { newTab } = createBrowser({ globalState: { get: (_: string, or: unknown) => or, update: async () => {} } }, { app: () => undefined, kill: () => {}, toChat: () => {}, siteCode: async () => { codes++; return codes === 1 ? undefined : `code-${codes}`; } });
	newTab();
	await Bun.sleep(1);
	const ask = async (url: string) => { posted.length = 0; fromToolbar({ type: 'visit', url, title: 'x' }); fromToolbar({ type: 'signIn' }); await Bun.sleep(2); return posted.filter(({ type }) => type === 'signIn'); };
	for (const url of ['https://pipilot.dev.evil.com/', 'http://app.pipilot.dev/', 'https://shop.pipilot.dev/', 'https://duck.ai/']) expect(await ask(url)).toEqual([]);
	expect(codes).toBe(0);
	expect(await ask('https://app.pipilot.dev/#')).toEqual([]);
	// Nobody was signed in to the chat then. Now there is.
	expect(await ask('https://app.pipilot.dev/?p=1')).toEqual([{ type: 'signIn', code: 'code-2' }]);
	expect(await ask('https://app.pipilot.dev/')).toEqual([]);
	expect(await ask('https://pipilot.dev/')).toEqual([{ type: 'signIn', code: 'code-3' }]);
});
