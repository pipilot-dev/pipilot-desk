// The browser: editor tabs that show any website in the system's own web engine. Each tab's toolbar (media/browser.js)
// drives its page directly; this side keeps history and bookmarks, starts the project's app, and lets PiPilot use a page.
const vscode = require('vscode');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const media = vscode.Uri.file(path.join(__dirname, 'media'));
const pageScript = fs.readFileSync(path.join(__dirname, 'media/page.js'), 'utf8').replace(/^\s*\/\/.*$/gm, '').trim();
/** Where dev servers usually listen, for the start page. */
const PORTS = [3000, 3001, 3333, 4173, 4200, 4321, 5173, 5174, 5500, 8000, 8080, 8081, 8888];
const HISTORY = 400;

/** The address as a URL: a bare host is a local server when it looks like one, and words are searched for. */
function toUrl(address) {
	const text = String(address).trim();
	if (/^https?:\/\//i.test(text)) return new URL(text);
	if (!text) throw new Error('Enter an address, such as localhost:3000, or words to search for.');
	if (/^[a-z][\w+.-]*:(?!\d)/i.test(text) && !/\s/.test(text)) throw new Error('Only web addresses open here, such as localhost:3000.');
	const local = /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(text);
	if (!local && (/\s/.test(text) || !/^[^/?#]+\.[^/?#.]|^[^/?#]+:\d/.test(text))) return new URL(`https://duckduckgo.com/?q=${encodeURIComponent(text)}`);
	return new URL(`${local ? 'http' : 'https'}://${text.replace(/^0\.0\.0\.0/, 'localhost')}`);
}
/** Pages served by this computer: the person's own apps. */
function isLocal(url) {
	try { return /^(localhost|.+\.localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(new URL(url).hostname); } catch { return false; }
}
/** The name a permission covers: a site and its www. form are one. */
const siteOf = url => new URL(url).host.replace(/^www\./, '');

const listens = (port, host) => new Promise(resolve => {
	const socket = net.connect({ port, host });
	const end = value => { socket.destroy(); resolve(value); };
	socket.setTimeout(250, () => end(false)).once('connect', () => end(true)).once('error', () => end(false));
});

/** `app(root)` starts the project's web app: `{ child, url }`, or undefined when it has none. `toChat({ text, picture })`. */
function createBrowser(context, { app, kill, toChat }) {
	const tabs = new Set();
	const allowed = new Set();
	const { globalState } = context;
	const library = () => ({ history: globalState.get('browser.history', []), bookmarks: globalState.get('browser.bookmarks', []) });
	const share = () => { const value = library(); for (const tab of tabs) tab.post({ type: 'library', library: value }); };
	const save = async (name, value) => { await globalState.update(`browser.${name}`, value); share(); };
	let last;
	let nextId = 0;
	let served;

	async function visit({ url, title }) {
		// The project's own app gets a new port each time: its old addresses lead nowhere.
		if (!/^https?:\/\//.test(url) || (served && new URL(url).origin === new URL(served.url).origin)) return;
		const { history } = library();
		if (history[0]?.url === url && history[0].title === title) return;
		await save('history', [{ url: url.slice(0, 2000), title: String(title ?? '').slice(0, 200), at: Date.now() }, ...history.filter(entry => entry.url !== url)].slice(0, HISTORY));
	}
	async function servers(tab) {
		const live = (await Promise.all(PORTS.map(async port => (await listens(port, '127.0.0.1') || await listens(port, '::1')) && port))).filter(Boolean);
		tab.post({ type: 'servers', servers: live.map(port => ({ url: `http://localhost:${port}/`, title: `Port ${port}`, live: true })) });
	}

	function newTab(address, preserveFocus = true) {
		const panel = vscode.window.createWebviewPanel('pipilot.browser', 'Browser', { viewColumn: vscode.ViewColumn.Active, preserveFocus }, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] });
		panel.iconPath = { light: vscode.Uri.joinPath(media, 'globe-light.svg'), dark: vscode.Uri.joinPath(media, 'globe-dark.svg') };
		const { webview } = panel;
		const waiting = new Map();
		const ready = new Promise(resolve => webview.onDidReceiveMessage(message => message.type === 'ready' && resolve()));
		const tab = { panel, url: '', post: message => ready.then(() => webview.postMessage(message)) };
		tab.use = request => new Promise(resolve => {
			const id = ++nextId;
			const timer = setTimeout(() => { waiting.delete(id); resolve({ error: 'The page did not answer.' }); }, 40_000);
			waiting.set(id, value => { clearTimeout(timer); waiting.delete(id); resolve(value); });
			tab.post({ type: 'use', id, request });
		});
		tab.go = address => {
			try { const url = toUrl(address).href; tab.url = url; return tab.post({ type: 'load', url }); } catch (error) { return tab.post({ type: 'say', address, title: 'That is not a web address', text: error.message }); }
		};
		tabs.add(tab); last = tab;
		panel.onDidChangeViewState(() => { if (panel.active) last = tab; });
		panel.onDidDispose(() => {
			tabs.delete(tab);
			for (const done of waiting.values()) done({ error: 'The browser tab was closed.' });
			if (last === tab) last = [...tabs].at(-1);
			if (served?.tab === tab) { kill(served.child); served = undefined; }
			tab.closed = true;
		});
		webview.onDidReceiveMessage(message => {
			switch (message.type) {
				case 'used': waiting.get(message.id)?.(message.value); break;
				case 'go': tab.go(message.address); break;
				case 'open': { const other = newTab(message.address, false); if (!message.address) other.home(true); break; }
				case 'outside': if (/^https?:\/\//.test(message.url)) vscode.env.openExternal(vscode.Uri.parse(message.url)); break;
				case 'visit': tab.url = message.url; panel.title = String(message.title || new URL(message.url).host).slice(0, 60); visit(message); break;
				case 'bookmark': { const others = library().bookmarks.filter(({ url }) => url !== message.url); if (/^https?:\/\//.test(message.url)) save('bookmarks', message.on ? [...others, { url: message.url, title: message.title }] : others); break; }
				case 'forget': save('history', []); break;
				case 'shot': toChat({ picture: `data:image/png;base64,${message.data}` }); break;
				case 'fix': toChat({ text: `Fix these errors from ${message.url}:\n\`\`\`\n${String(message.text).slice(0, 4000)}\n\`\`\`\n` }); break;
				case 'picked': toChat({ text: `This element on ${message.url}: \`${message.selector}\`${message.text ? `, showing “${message.text}”` : ''}\n\`\`\`html\n${message.html}\n\`\`\`\n` }); break;
			}
		});
		tab.home = focus => { tab.post({ type: 'home' }); if (focus) tab.post({ type: 'command', name: 'address' }); servers(tab); };
		const nonce = crypto.randomBytes(16).toString('base64url');
		const uri = name => webview.asWebviewUri(vscode.Uri.joinPath(media, name));
		webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'"><link rel="stylesheet" href="${uri('browser.css')}"></head><body><script nonce="${nonce}" src="${uri('render.js')}"></script><script nonce="${nonce}" src="${uri('browser.js')}"></script></body></html>`;
		tab.post({ type: 'setup', script: pageScript });
		tab.post({ type: 'library', library: library() });
		if (address) tab.go(address);
		return tab;
	}

	/** Shows the project's web app, starting it when needed; the start page when it has none. */
	function open(root, size) {
		if (last) {
			last.panel.reveal(undefined, true);
			if (size) last.post({ type: 'size', size });
			return last.started ?? Promise.resolve(last.url);
		}
		const tab = newTab();
		if (size) tab.post({ type: 'size', size });
		const starting = app(root);
		if (!starting) { tab.home(true); return Promise.resolve(); }
		tab.post({ type: 'say', title: 'Starting your app', text: 'The first start can take a few minutes.', busy: true });
		tab.started = starting.then(({ child, url }) => {
			if (tab.closed) { kill(child); throw new Error('The browser tab was closed.'); }
			served = { child, tab, url };
			child.once('exit', () => { if (served?.child === child) { served = undefined; tab.started = undefined; if (!tab.closed) tab.post({ type: 'say', title: 'Your app stopped', text: 'Close this tab and open the browser again to restart it.' }); } });
			tab.go(url);
			return url;
		}).catch(error => { tab.started = undefined; if (!tab.closed) tab.post({ type: 'say', title: 'Your app did not start', text: error.message }); throw error; });
		return tab.started;
	}

	/**
	 * PiPilot's use of the browser. Pages of this computer are free to use. On any other site the person may be signed
	 * in, so each needs their word once: without it the reply is `{ needs: site }`, and `allow` brings it.
	 */
	async function use(root, { allow, ...request }) {
		if (allow) allowed.add(allow);
		const may = url => isLocal(url) || allowed.has(siteOf(url));
		if (request.action === 'open' && request.url) {
			let url;
			try { url = toUrl(request.url).href; } catch (error) { return { error: error.message }; }
			if (!may(url)) return { needs: siteOf(url) };
			request.url = url;
			if (!last) newTab();
			last.url = url;
		} else if (request.action === 'open') {
			const size = request.size;
			if (last && served?.url && !isLocal(last.url)) request.url = served.url;
			else { try { await open(root, size); } catch (error) { return { error: `The app did not start: ${error.message}` }; } }
			if (!last.url) return { error: 'This project has no web app to open. Give a `url`.' };
			if (!may(last.url)) return { needs: siteOf(last.url) };
		}
		const tab = last;
		if (!tab) return { error: 'No browser tab is open. Use action "open" first.' };
		if (tab.url && !may(tab.url)) return { needs: siteOf(tab.url) };
		if (!tab.panel.visible) tab.panel.reveal(undefined, true);
		// The page may have moved since: the toolbar acts only where this was allowed.
		const reply = await tab.use(request.action === 'open' || !tab.url ? request : { ...request, at: new URL(tab.url).origin });
		if (reply.url) tab.url = reply.url;
		// A press can lead to another site: what it shows waits for the person's word too.
		if (reply.url && !may(reply.url)) return { needs: siteOf(reply.url), then: 'screen' };
		return reply.url && !isLocal(reply.url) ? { ...reply, foreign: true } : reply;
	}

	const command = name => last?.panel.active && last.post({ type: 'command', name });
	return {
		open, use, command, newTab: () => newTab(undefined, false).home(true),
		visible: () => [...tabs].find(({ panel }) => panel.visible)?.panel,
		dispose: () => { for (const { panel } of [...tabs]) panel.dispose(); },
	};
}
module.exports = { createBrowser, toUrl, isLocal, siteOf };
