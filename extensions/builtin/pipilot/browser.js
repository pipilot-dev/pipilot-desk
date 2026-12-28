// The browser: editor tabs that show any website in the system's own web engine. Each tab's toolbar (media/browser.js)
// drives its page directly; this side keeps history and bookmarks, starts the project's app, and lets PiPilot use a page.
const vscode = require('vscode');
const { fenced, prompt, questionOf, read, SECRET } = require('./free-ai.js');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const media = vscode.Uri.file(path.join(__dirname, 'media'));
const pageScript = fs.readFileSync(path.join(__dirname, 'media/page.js'), 'utf8').replace(/^\s*\/\/.*$/gm, '').trim();
/** Where dev servers usually listen, for the start page. */
const PORTS = [3000, 3001, 3333, 4173, 4200, 4321, 5173, 5174, 5500, 8000, 8080, 8081, 8888];
const HISTORY = 400;
/** The AI chat anyone can use without an account. */
const FREE_AI = 'https://duck.ai/chat';
const isFree = url => /^https:\/\/(www\.)?duck\.ai(\/|$)/i.test(url);
const PICTURE = /^data:image\/(png|jpeg|webp|gif);base64,[\w+/=]+$/;
const LARGEST = 20 * 1024 * 1024;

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
/** The page of the project that `address` names, as `index.html`, a path or a file: address do; undefined for others. */
function pageOf(root, address) {
	const text = String(address ?? '').trim();
	if (!root || !/\.html?([?#]|$)/i.test(text) || /^https?:/i.test(text)) return undefined;
	try {
		const file = path.resolve(root, /^file:/i.test(text) ? fileURLToPath(text.replace(/[?#].*$/, '')) : text.replace(/[?#].*$/, ''));
		const inside = path.relative(fs.realpathSync(root), fs.realpathSync(file));
		if (!inside || inside.startsWith('..') || path.isAbsolute(inside) || !fs.statSync(file).isFile()) return undefined;
		return inside.split(path.sep).map(encodeURIComponent).join('/');
	} catch { return undefined; }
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

/** A picture's data URL by its first bytes: what a site calls it does not count. */
function pictureUrl(bytes) {
	const hex = bytes.subarray(0, 12).toString('hex');
	const type = hex.startsWith('89504e47') ? 'png' : hex.startsWith('ffd8ff') ? 'jpeg' : hex.startsWith('474946') ? 'gif' : /^52494646.{8}57454250/.test(hex) ? 'webp' : undefined;
	return type && `data:image/${type};base64,${bytes.toString('base64')}`;
}
/** `name` in `folder`, numbered when it is taken. */
function freeName(folder, name) {
	const { name: stem, ext } = path.parse(name);
	for (let number = 0; ; number++) { const file = path.join(folder, `${stem}${number ? ` (${number})` : ''}${ext}`); if (!fs.existsSync(file)) return file; }
}

/** `app(root)` starts the project's web app: `{ child, url }`, or undefined when it has none. `toChat({ text, picture })`. */
function createBrowser(context, { app, files = async () => undefined, kill, toChat, siteCode = async () => undefined }) {
	const tabs = new Set();
	const allowed = new Set();
	const { globalState } = context;
	const library = () => ({ history: globalState.get('browser.history', []), bookmarks: globalState.get('browser.bookmarks', []) });
	/** The server of the project's own pages, started for the first one and ended with the last tab. */
	let pages;
	async function addressOfPage(page) {
		if (!pages) { const starting = files(folder()), over = () => { if (pages === starting) pages = undefined; }; pages = starting; starting.then(({ child }) => child.once('exit', over), over); }
		return `${(await pages).url}/${page}`;
	}
	const share = () => { const value = library(); for (const tab of tabs) tab.post({ type: 'library', library: value }); };
	const save = async (name, value) => { await globalState.update(`browser.${name}`, value); share(); };
	const OURS = ['https://pipilot.dev', 'https://www.pipilot.dev', 'https://app.pipilot.dev'];
	const signedIn = new Set();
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
	const folder = () => vscode.workspace.workspaceFolders?.find(({ uri }) => uri.scheme === 'file')?.uri.fsPath;
	/** A picture the person chose on a page: its data, or the address the page itself may not read it from. */
	async function picture({ data, src }) {
		if (data) { if (PICTURE.test(data)) return data; throw new Error('This picture could not be read.'); }
		if (!/^https:\/\//.test(src) || isLocal(src)) throw new Error('This picture could not be read.');
		const response = await fetch(src, { signal: AbortSignal.timeout(20_000) });
		if (!response.ok || Number(response.headers.get('content-length')) > LARGEST) throw new Error('This picture could not be loaded.');
		const url = pictureUrl(Buffer.from(await response.arrayBuffer()));
		if (!url) throw new Error('This picture could not be read.');
		return url;
	}
	async function savePicture(message) {
		const [, type, data] = /^data:image\/(\w+);base64,(.*)$/s.exec(await picture(message));
		const root = folder();
		const target = await vscode.window.showSaveDialog({ defaultUri: root && vscode.Uri.file(freeName(root, `picture.${type === 'jpeg' ? 'jpg' : type}`)), title: 'Save the Picture' });
		if (!target) return;
		await vscode.workspace.fs.writeFile(target, Buffer.from(data, 'base64'));
		return `Saved as ${vscode.workspace.asRelativePath(target)}`;
	}
	/** A downloaded file for the chat: a picture as one, text as text, and any other as a copy in the project the agent can open. */
	async function sendFile(file) {
		const { size } = await fs.promises.stat(file);
		const name = path.basename(file);
		const small = size <= LARGEST ? await fs.promises.readFile(file) : undefined;
		const url = small && pictureUrl(small);
		if (url) { toChat({ picture: url }); return 'Added to the chat'; }
		const text = small && size <= 60_000 && !small.includes(0) && small.toString('utf8');
		if (text && !text.includes('\uFFFD')) { toChat({ text: `${name}:\n${fenced(text, path.extname(name).slice(1))}\n` }); return 'Added to the chat'; }
		const root = folder();
		if (!root) throw new Error('Open a folder first: this file is copied there for PiPilot.');
		await fs.promises.mkdir(path.join(root, 'downloads'), { recursive: true });
		const copy = freeName(path.join(root, 'downloads'), name);
		await fs.promises.copyFile(file, copy, fs.constants.COPYFILE_EXCL);
		const inProject = path.relative(root, copy).split(path.sep).join('/');
		toChat({ text: `@${inProject} ` });
		return `Copied to ${inProject}`;
	}
	/** The errors the editor finds in these files. */
	const errorsIn = (root, names) => names.flatMap(name => vscode.languages.getDiagnostics(vscode.Uri.joinPath(vscode.Uri.file(root), name)).filter(({ severity }) => severity === 0).slice(0, 8).map(({ range, message }) => `${name} line ${range.start.line + 1}: ${message.split('\n')[0].slice(0, 300)}`)).slice(0, 25);
	/** A request as the free AI gets it, with the files it names, the one in the editor and its errors. */
	async function aboutProject(about) {
		const root = folder();
		if (!root || !vscode.workspace.isTrusted) return prompt(about);
		const names = (await vscode.workspace.findFiles('**/*', '**/{node_modules,.git,dist,build,out,target,vendor,.next}/**', 400)).map(uri => vscode.workspace.asRelativePath(uri, false)).sort();
		const open = (vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0])?.document.uri;
		const files = [...about.files ?? [], ...[...about.request.matchAll(/(?:^|\s)@([^\s@]+)/g)].map(([, name]) => name.replace(/[.,;:!?)]+$/, ''))];
		if (open?.scheme === 'file' && vscode.workspace.getWorkspaceFolder(open)) files.push(vscode.workspace.asRelativePath(open, false));
		return prompt({ ...about, root, files, names, problems: errorsIn(root, files.filter(name => !SECRET.test(name))) });
	}
	/**
	 * Shows the AI chat: its open tab, the given empty one, or a new one. `about` is a request for the project (`prompt`),
	 * `text` a message that is ready; the answers to both come back to the chat, by themselves with `auto`. `fresh` begins
	 * a new conversation there.
	 */
	async function freeAi({ kind = 'chat', text = '', about, attach = [], fresh = false, auto = false } = {}, from) {
		if (about) text = await aboutProject(about);
		let tab = [...tabs].find(({ url }) => isFree(url));
		const open = !!tab;
		if (!tab) { tab = from && !from.url ? from : newTab(undefined, false); tab.go(FREE_AI); }
		tab.panel.reveal(undefined, false);
		if (text) tab.asked = questionOf(text);
		if (!open || text || kind !== 'chat') tab.post({ type: 'free', kind, text, back: !!text, fresh: open && fresh, files: attach, auto });
	}
	/** Nobody waits for an answer any more: the next one stays there until the person brings it. */
	const freeOver = () => { for (const tab of tabs) if (isFree(tab.url)) tab.post({ type: 'over' }); };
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
		const tell = async work => { let text; try { text = await work(); } catch (error) { text = error.message; } tab.post({ type: 'told', text }); };
		tab.go = address => {
			try { const url = toUrl(address).href; tab.url = url; return tab.post({ type: 'load', url }); } catch (error) { return tab.post({ type: 'say', address, title: 'That is not a web address', text: error.message }); }
		};
		tabs.add(tab); last = tab;
		panel.onDidChangeViewState(() => { if (panel.active) last = tab; });
		panel.onDidDispose(() => {
			tabs.delete(tab);
			for (const done of waiting.values()) done({ error: 'The browser tab was closed.' });
			if (last === tab) last = [...tabs].at(-1);
			if (!tabs.size) { pages?.then(server => kill(server.child), () => {}); pages = undefined; }
			if (served?.tab === tab) { kill(served.child); served = undefined; }
			tab.closed = true;
		});
		webview.onDidReceiveMessage(message => {
			switch (message.type) {
				case 'used': waiting.get(message.id)?.(message.value); break;
				case 'go': { const page = vscode.workspace.isTrusted ? pageOf(folder(), message.address) : undefined; if (page) addressOfPage(page).then(tab.go, error => tab.post({ type: 'say', title: 'That page did not open', text: error.message })); else tab.go(message.address); break; }
				case 'open': { const other = newTab(message.address, false); if (!message.address) other.home(true); break; }
				case 'outside': if (/^https?:\/\//.test(message.url)) vscode.env.openExternal(vscode.Uri.parse(message.url)); break;
				case 'visit': tab.url = message.url; panel.title = String(message.title || new URL(message.url).host).slice(0, 60); visit(message); break;
				// Once for each address and run of the IDE: someone who signs out there stays out.
				case 'signIn': {
					let origin; try { ({ origin } = new URL(tab.url)); } catch { break; }
					if (!OURS.includes(origin) || signedIn.has(origin)) break;
					signedIn.add(origin);
					siteCode().then(code => { if (code) tab.post({ type: 'signIn', code }); else signedIn.delete(origin); });
					break;
				}
				case 'bookmark': { const others = library().bookmarks.filter(({ url }) => url !== message.url); if (/^https?:\/\//.test(message.url)) save('bookmarks', message.on ? [...others, { url: message.url, title: message.title }] : others); break; }
				case 'forget': save('history', []); break;
				case 'shot': toChat({ picture: `data:image/png;base64,${message.data}` }); break;
				case 'freeAi': freeAi({ kind: message.kind }, tab); break;
				case 'text': if (message.what === 'answer' && isFree(tab.url) && (tab.asked !== undefined || read(String(message.text)).length)) { toChat({ question: questionOf(String(message.question ?? '')).slice(0, 20_000) || tab.asked || 'Asked Duck.ai', text: String(message.text).slice(0, 200_000), size: Number(message.size) || 0 }); tab.post({ type: 'told', text: 'Put in the chat' }); break; }
					toChat({ text: `${{ selection: 'From', answer: 'An answer from', page: message.ai ? 'A chat on' : 'The page' }[message.what]} ${message.ai ? 'Duck.ai' : message.url}:\n\n${String(message.text).slice(0, 60_000)}\n` }); tab.post({ type: 'told', text: 'Added to the chat' }); break;
				case 'format': freeAi({ about: { request: '' } }); break;
				case 'image': tell(async () => { toChat({ picture: await picture(message) }); return 'Added to the chat'; }); break;
				case 'saveImage': tell(() => savePicture(message)); break;
				case 'file': tell(() => sendFile(String(message.path))); break;
				case 'reveal': vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(String(message.path))); break;
				case 'fix': toChat({ text: `Fix these errors from ${message.url}:\n\`\`\`\n${String(message.text).slice(0, 4000)}\n\`\`\`\n` }); break;
				case 'picked': toChat({ text: `This element on ${message.url}: \`${message.selector}\`${message.text ? `, showing “${message.text}”` : ''}\n\`\`\`html\n${message.html}\n\`\`\`\n` }); break;
			}
		});
		tab.home = focus => { tab.post({ type: 'home' }); if (focus) tab.post({ type: 'command', name: 'address' }); servers(tab); };
		const nonce = crypto.randomBytes(16).toString('base64url');
		const uri = name => webview.asWebviewUri(vscode.Uri.joinPath(media, name));
		webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'"><link rel="stylesheet" href="${uri('browser.css')}"></head><body><script nonce="${nonce}" src="${uri('render.js')}"></script><script nonce="${nonce}" src="${uri('browser.js')}"></script></body></html>`;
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
			const page = pageOf(root, request.url);
			try { url = page ? await addressOfPage(page) : toUrl(request.url).href; } catch (error) { return { error: error.message }; }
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
		open, use, command, freeAi, freeOver, newTab: () => newTab(undefined, false).home(true),
		visible: () => [...tabs].find(({ panel }) => panel.visible)?.panel,
		dispose: () => { for (const { panel } of [...tabs]) panel.dispose(); },
	};
}
module.exports = { createBrowser, pageOf, toUrl, isLocal, siteOf };
