// Previews in editor tabs. Phones and desktop windows run in Shipvo; web projects run their own dev server.
const vscode = require('vscode');
const cp = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const SHIPVO = '@shipvo/cli@0.1.14';
const TARGETS = {
	ios: { label: 'iPhone', icon: 'device-mobile' }, android: { label: 'Android phone', icon: 'device-mobile' },
	windows: { label: 'Windows', icon: 'device-desktop' }, mac: { label: 'macOS', icon: 'device-desktop' }, linux: { label: 'Linux', icon: 'device-desktop' },
	web: { label: 'Browser', icon: 'globe' },
};
const media = vscode.Uri.file(path.join(__dirname, 'media'));
const running = new Map();
let output;

function manifest(root) {
	try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { return {}; }
}
/** The targets this project can run on, the best first. */
function targetsFor(root) {
	const { dependencies = {}, devDependencies = {}, scripts = {} } = manifest(root);
	const has = name => name in dependencies || name in devDependencies;
	if (has('expo') || has('react-native')) return ['ios', 'android'];
	if (has('electron')) return ['windows', 'mac', 'linux'];
	return scripts.dev || scripts.start || fs.existsSync(path.join(root, 'index.html')) ? ['web'] : [];
}
const freePort = () => new Promise((resolve, reject) => {
	const server = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});
const npm = name => process.platform === 'win32' ? `${name}.cmd` : name;
function kill(child) {
	if (child.exitCode !== null || !child.pid) return;
	if (process.platform === 'win32') cp.spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']);
	else try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
}

async function start(root, target) {
	const port = await freePort();
	let command;
	if (target === 'web') {
		const { scripts = {} } = manifest(root);
		const script = scripts.dev ? 'dev' : scripts.start ? 'start' : undefined;
		command = script ? [npm('npm'), ['run', script]] : [process.execPath, [path.join(__dirname, 'static.js'), root, String(port)]];
	} else {
		if (target === 'ios' || target === 'android') {
			// Shipvo reads an app id from shipvo.json; a preview never publishes, so a stub does.
			const config = path.join(root, 'shipvo.json');
			if (!fs.existsSync(config)) fs.writeFileSync(config, JSON.stringify({ appId: 'pipilot-app', controlPlane: 'https://shipvo.dev', publicKey: 'pipilot-preview', pipilotStub: true }));
		}
		const args = ['run', target, '--no-open', '--port', String(port)];
		const local = path.join(root, 'node_modules/.bin', npm('shipvo'));
		command = fs.existsSync(local) ? [local, args] : [npm('npx'), ['-y', SHIPVO, ...args]];
	}
	const [file, args] = command;
	output.appendLine(`> ${file} ${args.join(' ')}`);
	const child = cp.spawn(file, args, { cwd: root, detached: process.platform !== 'win32', shell: process.platform === 'win32', env: { ...process.env, PORT: String(port), BROWSER: 'none' } });
	const lines = [];
	let printed;
	for (const stream of [child.stdout, child.stderr]) stream.on('data', data => {
		const text = data.toString().replace(/\x1b\[[\d;?]*[A-Za-z]/g, '');
		output.append(text);
		lines.push(text);
		if (lines.length > 40) lines.shift();
		// A dev server picks its own port and prints it.
		printed ??= /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+/.exec(text)?.[0];
	});
	const spawnError = new Promise((_, reject) => child.once('error', error => reject(new Error(error.code === 'ENOENT' ? 'Node.js is not installed, or not on PATH. Previews need Node 22 or later: https://nodejs.org' : error.message))));
	spawnError.catch(() => {});
	const ready = async () => {
		// The first run downloads packages and builds the app.
		for (let waited = 0; waited < 300; waited++) {
			if (child.exitCode !== null) throw new Error(`The preview stopped while starting.\n${lines.join('').trim().slice(-800)}`);
			const url = target === 'web' ? printed ?? (command[0] === process.execPath ? `http://127.0.0.1:${port}` : undefined) : `http://127.0.0.1:${port}`;
			if (url && await fetch(url, { signal: AbortSignal.timeout(3000) }).then(r => r.status < 500, () => false)) return url;
			await new Promise(resolve => setTimeout(resolve, 1000));
		}
		throw new Error('The preview did not start in 5 minutes. See the PiPilot output for why.');
	};
	try { return { child, url: await Promise.race([ready(), spawnError]) }; } catch (error) { kill(child); throw error; }
}

const page = (body, csp) => `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; ${csp}">
<style>html,body{height:100%;margin:0;padding:0;overflow:hidden;background:var(--vscode-editor-background);color:var(--vscode-foreground);font:13px/1.5 var(--vscode-font-family)}iframe{border:0;width:100%;height:100%;display:block}main{height:100%;display:grid;place-content:center;justify-items:center;gap:14px;text-align:center;padding:24px;box-sizing:border-box}i{width:28px;height:28px;border-radius:50%;border:2.5px solid var(--vscode-widget-border);border-top-color:var(--vscode-textLink-foreground);animation:s .8s linear infinite}@keyframes s{to{transform:rotate(1turn)}}p{margin:0;color:var(--vscode-descriptionForeground);max-width:46ch;white-space:pre-wrap}h1{font-size:15px;margin:0}@media(prefers-reduced-motion:reduce){i{animation:none}}</style>${body}`;
const escape = text => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Shows `target`, starting it when needed; one tab and one process per project and target. */
async function open(root, target) {
	if (target === 'web') return openBrowser(root);
	const key = `${target}:${root}`;
	const current = running.get(key);
	if (current) { current.panel.reveal(); return current.started; }
	// Shipvo keeps one run per project: a second phone or window replaces the first.
	for (const [other, entry] of running) if (other.endsWith(`:${root}`) && !other.startsWith('web:')) entry.panel.dispose();
	const { label } = TARGETS[target];
	const panel = vscode.window.createWebviewPanel('pipilot.preview', label, { viewColumn: vscode.ViewColumn.Active, preserveFocus: true }, { enableScripts: true, retainContextWhenHidden: true });
	const entry = { panel };
	running.set(key, entry);
	let closed = false;
	panel.onDidDispose(() => { closed = true; if (running.get(key) === entry) running.delete(key); if (entry.child) kill(entry.child); });
	panel.webview.html = page(`<main><i></i><h1>Starting ${escape(label)}</h1><p>The first start builds the app and can take a few minutes.</p></main>`, '');
	entry.started = start(root, target).then(({ child, url }) => {
		entry.child = child;
		if (closed) { kill(child); throw new Error('The preview tab was closed.'); }
		child.once('exit', () => { if (!closed) panel.webview.html = page(`<main><h1>${escape(label)} stopped</h1><p>Close this tab and open the preview again.</p></main>`, ''); });
		panel.webview.html = page(`<iframe src="${escape(url)}/" allow="clipboard-read; clipboard-write; camera; microphone; geolocation"></iframe>`, `frame-src ${new URL(url).origin}`);
		return url;
	}).catch(error => {
		if (running.get(key) === entry) running.delete(key);
		if (!closed) panel.webview.html = page(`<main><h1>${escape(label)} did not start</h1><p>${escape(error.message)}</p></main>`, '');
		throw error;
	});
	return entry.started;
}

/** The address as a URL: a bare host is a local server when it looks like one. */
function toUrl(address) {
	const text = String(address).trim();
	if (/^https?:\/\//i.test(text)) return new URL(text);
	if (/^[a-z][\w+.-]*:(?!\d)/i.test(text) || !text) throw new Error('Enter a web address, such as localhost:3000.');
	return new URL(`${/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(text) ? 'http' : 'https'}://${text.replace(/^0\.0\.0\.0/, 'localhost')}`);
}
/** Many sites refuse to be shown inside another app, which would leave an empty page. */
async function framable(url) {
	const reply = await fetch(url, { signal: AbortSignal.timeout(10_000) });
	reply.body?.cancel().catch(() => {});
	const ancestors = /frame-ancestors([^;]*)/i.exec(reply.headers.get('content-security-policy') ?? '')?.[1];
	return !reply.headers.get('x-frame-options') && (ancestors === undefined || /(^|\s)\*(\s|$)/.test(ancestors));
}

let browser;
/**
 * The browser tab. It shows the project's own web app when there is one, or any address the person enters.
 * `size` is 'phone', 'tablet' or 'desktop'; left out, it stays as it was.
 */
async function openBrowser(root, size) {
	if (browser) {
		browser.panel.reveal(undefined, true);
		if (size) browser.post({ size });
		return browser.started;
	}
	const panel = vscode.window.createWebviewPanel('pipilot.browser', 'Browser', { viewColumn: vscode.ViewColumn.Active, preserveFocus: true }, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] });
	const { webview } = panel;
	const key = `web:${root}`;
	const entry = { panel };
	const ready = new Promise(resolve => webview.onDidReceiveMessage(message => message.type === 'ready' && resolve()));
	const post = message => ready.then(() => webview.postMessage(message));
	browser = Object.assign(entry, { post });
	running.set(key, entry);
	let closed = false;
	panel.onDidDispose(() => { closed = true; if (browser === entry) browser = undefined; if (running.get(key) === entry) running.delete(key); if (entry.child) kill(entry.child); });
	webview.onDidReceiveMessage(async message => {
		if (message.type === 'outside' && /^https?:\/\//.test(message.url)) vscode.env.openExternal(vscode.Uri.parse(message.url));
		if (message.type !== 'go') return;
		let url;
		try {
			url = toUrl(message.address).href;
			post(await framable(url) ? { type: 'load', url } : { type: 'say', address: url, title: 'This site does not open inside other apps', text: 'You can see it in your own browser.', outside: url });
		} catch (error) { post({ type: 'say', address: url, title: url ? 'This page did not answer' : 'That is not a web address', text: url ? 'Check the address, and that its server is running.' : error.message }); }
	});
	const nonce = require('node:crypto').randomBytes(16).toString('base64url');
	const uri = name => webview.asWebviewUri(vscode.Uri.joinPath(media, name));
	webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src http: https:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'"><link rel="stylesheet" href="${uri('browser.css')}"></head><body><script nonce="${nonce}" src="${uri('render.js')}"></script><script nonce="${nonce}" src="${uri('browser.js')}"></script></body></html>`;
	if (size) post({ size });
	if (!root || !vscode.workspace.isTrusted || !targetsFor(root).includes('web')) {
		post({ type: 'say', title: 'Where to?', text: 'Enter an address above. When your project has a web app, it opens here by itself.', focus: true });
		return entry.started = Promise.resolve();
	}
	post({ type: 'say', title: 'Starting your app', text: 'The first start can take a few minutes.', busy: true });
	entry.started = start(root, 'web').then(({ child, url }) => {
		entry.child = child;
		if (closed) { kill(child); throw new Error('The browser tab was closed.'); }
		child.once('exit', () => { if (!closed) post({ type: 'say', title: 'Your app stopped', text: 'Close this tab and open the browser again to restart it.' }); });
		post({ type: 'load', url: `${url}/` });
		return url;
	}).catch(error => { if (!closed) post({ type: 'say', title: 'Your app did not start', text: error.message }); throw error; });
	return entry.started;
}
/** The app on a phone: the simulated one for a phone app, a phone-sized page for a web app. */
async function openPhone(root) {
	const targets = root ? targetsFor(root) : [];
	if (targets.includes('ios')) {
		const target = running.has(`android:${root}`) ? 'android' : running.has(`ios:${root}`) ? 'ios' : await pick(root);
		return target && open(root, target);
	}
	return openBrowser(root, 'phone');
}

async function pick(root) {
	const targets = targetsFor(root);
	if (!targets.length) { vscode.window.showInformationMessage('There is nothing to preview yet. Previews work for Expo, Electron and web projects.'); return; }
	if (targets.length === 1) return targets[0];
	return (await vscode.window.showQuickPick(targets.map(target => ({ label: `$(${TARGETS[target].icon}) ${TARGETS[target].label}`, target })), { placeHolder: 'Preview on' }))?.target;
}
/** The preview the person is looking at, if any. */
const shown = () => [...running.values()].find(({ panel }) => panel.visible)?.panel;
const stopAll = () => { for (const { panel } of [...running.values()]) panel.dispose(); };
module.exports = { open, openBrowser, openPhone, pick, shown, stopAll, targetsFor, TARGETS, setOutput: channel => { output = channel; } };
