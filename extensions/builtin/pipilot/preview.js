// Previews in editor tabs. Phones and desktop windows run in Shipvo; web projects run their own dev server.
const vscode = require('vscode');
const cp = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createBrowser } = require('./browser.js');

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
	if (target === 'web' || target === 'files') {
		const { scripts = {} } = target === 'web' ? manifest(root) : {};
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
	// Windows runs .cmd files through its shell alone, which splits a path at its spaces unless it is quoted.
	const shell = process.platform === 'win32' && /\.cmd$/i.test(file);
	const child = cp.spawn(shell && /\s/.test(file) ? `"${file}"` : file, args, { cwd: root, detached: process.platform !== 'win32', shell, windowsHide: true, env: { ...process.env, PORT: String(port), BROWSER: 'none' } });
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
			const url = target === 'web' || target === 'files' ? printed ?? (command[0] === process.execPath ? `http://127.0.0.1:${port}` : undefined) : `http://127.0.0.1:${port}`;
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
	if (target === 'web') return browser.open(root);
	const key = `${target}:${root}`;
	const current = running.get(key);
	if (current) { current.panel.reveal(); return current.started; }
	// Shipvo keeps one run per project: a second phone or window replaces the first.
	for (const [other, entry] of running) if (other.endsWith(`:${root}`)) entry.panel.dispose();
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

let browser;
/** Makes the browser, which starts this project's web app when it has one. `toChat` hands the chat what the person picked. */
function setUp(context, toChat, siteCode) {
	const app = root => root && vscode.workspace.isTrusted && targetsFor(root).includes('web') ? start(root, 'web') : undefined;
	return browser = createBrowser(context, { app, files: root => start(root, 'files'), kill, toChat, siteCode });
}
/** The app on a phone: the simulated one for a phone app, a phone-sized page for a web app. */
async function openPhone(root) {
	const targets = root ? targetsFor(root) : [];
	if (targets.includes('ios')) {
		const target = running.has(`android:${root}`) ? 'android' : running.has(`ios:${root}`) ? 'ios' : await pick(root);
		return target && open(root, target);
	}
	return browser.open(root, 'phone');
}

async function pick(root) {
	const targets = targetsFor(root);
	if (!targets.length) { vscode.window.showInformationMessage('There is nothing to preview yet. Previews work for Expo, Electron and web projects.'); return; }
	if (targets.length === 1) return targets[0];
	return (await vscode.window.showQuickPick(targets.map(target => ({ label: `$(${TARGETS[target].icon}) ${TARGETS[target].label}`, target })), { placeHolder: 'Preview on' }))?.target;
}
/** The preview the person is looking at, if any. */
const shown = () => [...running.values()].find(({ panel }) => panel.visible)?.panel ?? browser.visible();
const stopAll = () => { for (const { panel } of [...running.values()]) panel.dispose(); browser.dispose(); };
module.exports = { setUp, open, openPhone, pick, shown, stopAll, targetsFor, TARGETS, setOutput: channel => { output = channel; } };
