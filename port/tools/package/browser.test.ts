// The browser tab's rules: which addresses open, and which sites PiPilot may use without the person's word.
import { expect, mock, test } from 'bun:test';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const root = join(import.meta.dir, '../../..');
type Message = { type: string; id?: number; request?: { action: string; url?: string } };
/** The tab's toolbar, as far as these rules reach it: it goes where it is told and answers with where it is. */
let landsOn: string | undefined;
const used: string[] = [];
function panel() {
	const listeners: ((message: object) => void)[] = [];
	const say = (message: object) => listeners.forEach(listener => listener(message));
	return {
		visible: true, active: true, title: '', reveal() {}, dispose() {}, onDidChangeViewState() {}, onDidDispose() {},
		webview: {
			cspSource: '', html: '', asWebviewUri: String, onDidReceiveMessage: (listener: (message: object) => void) => { listeners.push(listener); queueMicrotask(() => say({ type: 'ready' })); },
			postMessage(message: Message) {
				if (message.type !== 'use') return;
				used.push(message.request!.action);
				say({ type: 'used', id: message.id, value: { url: landsOn ?? message.request!.url, text: 'the page' } });
			},
		},
	};
}
const stored = new Map<string, unknown>();
mock.module('vscode', () => ({ default: {}, Uri: { file: String, joinPath: (...parts: unknown[]) => parts.join('/') }, ViewColumn: { Active: -1 }, window: { createWebviewPanel: panel }, env: {} }));
const { createBrowser, toUrl, isLocal } = createRequire(import.meta.url)(join(root, 'extensions/builtin/pipilot/browser.js'));
const browser = () => createBrowser({ globalState: { get: (key: string, or: unknown) => stored.get(key) ?? or, update: async (key: string, value: unknown) => { stored.set(key, value); } } }, { app: () => undefined, kill() {}, toChat() {} });

test('addresses open as people type them, and words are searched for', () => {
	const cases = {
		'localhost:3000': 'http://localhost:3000/', '0.0.0.0:5173/a': 'http://localhost:5173/a', '127.0.0.1:80': 'http://127.0.0.1/', 'pipilot.dev': 'https://pipilot.dev/', 'pipilot.dev/docs?x=1': 'https://pipilot.dev/docs?x=1',
		'http://a.b/c': 'http://a.b/c', 'myhost:8080': 'https://myhost:8080/', 'honey recipes': 'https://duckduckgo.com/?q=honey%20recipes', honey: 'https://duckduckgo.com/?q=honey', 'what is 1.5': 'https://duckduckgo.com/?q=what%20is%201.5',
	};
	for (const [typed, url] of Object.entries(cases)) expect(toUrl(typed).href, typed).toBe(url);
	for (const typed of ['', '  ', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'command:pipilot.signOut']) expect(() => toUrl(typed), typed).toThrow();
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
