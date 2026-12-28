// The Welcome tab: setting up on the first start, starting a project from an idea, the tour and what is new.
// media/home.js draws it; this side makes folders, opens projects and keeps what the person has done.
const vscode = require('vscode');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { closeSleeping } = require('./tabs.js');

const media = vscode.Uri.file(path.join(__dirname, 'media'));
const news = JSON.parse(fs.readFileSync(path.join(__dirname, 'media/news.json'), 'utf8'));
const VIEWS = ['home', 'setup', 'tour', 'news', 'models'];
const THEMES = ['PiPilot Dark', 'PiPilot Light', 'Default High Contrast'];
/** What the page may run. */
const COMMANDS = new Set(['workbench.action.files.openFolder', 'git.clone', 'workbench.action.showCommands', 'workbench.action.selectTheme', 'workbench.action.openSettings', 'workbench.action.openGlobalKeybindings', 'pipilot.chat.focus', 'pipilot.history', 'pipilot.browser', 'pipilot.freeAi', 'pipilot.phone', 'pipilot.preview', 'pipilot.terminal', 'pipilot.home', 'pipilot.models', 'pipilot.agent.page', 'pipilot.cloudRuns.focus']);
const EDITORS = { 'VS Code': 'Code', Cursor: 'Cursor', Windsurf: 'Windsurf', VSCodium: 'VSCodium' };
/** Settings worth bringing along from another editor: how the text looks and is written. */
const TAKEN = /^(editor\.(fontFamily|fontSize|fontLigatures|fontWeight|lineHeight|letterSpacing|tabSize|insertSpaces|detectIndentation|wordWrap|wordWrapColumn|formatOnSave|formatOnPaste|formatOnType|lineNumbers|cursorStyle|cursorBlinking|cursorSmoothCaretAnimation|renderWhitespace|rulers|minimap\.enabled|stickyScroll\.enabled|bracketPairColorization\.enabled|guides\..+|linkedEditing|multiCursorModifier|mouseWheelZoom)|files\.(autoSave|autoSaveDelay|trimTrailingWhitespace|insertFinalNewline|eol)|terminal\.integrated\.(fontFamily|fontSize|cursorStyle|cursorBlinking)|git\.(autofetch|confirmSync|enableSmartCommit))$/;
const LONGEST = 20_000;

/** A folder name every system takes, or undefined. */
function cleanName(name) {
	const clean = String(name ?? '').trim().replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-').replace(/[. ]+$/, '').replace(/^\.+/, '').slice(0, 80);
	return clean && !/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(clean) ? clean : undefined;
}
/** `name` in `parent`, numbered when something is there: an empty folder of that name is taken as it is. */
function freeFolder(parent, name) {
	for (let number = 1; ; number++) {
		const folder = path.join(parent, number > 1 ? `${name}-${number}` : name);
		try { if (!fs.readdirSync(folder).length) return folder; } catch (error) { if (error.code === 'ENOENT') return folder; }
	}
}
/** JSON with comments and trailing commas, as editors keep their settings. */
function readSettings(file) {
	const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
	const plain = text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, part => part[0] === '"' ? part : '');
	return JSON.parse(plain.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, part => part[0] === '"' ? part : ''));
}
function editorsHere(base = process.platform === 'win32' ? process.env.APPDATA : process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')) {
	if (!base) return [];
	return Object.entries(EDITORS).flatMap(([name, folder]) => {
		try {
			const settings = Object.entries(readSettings(path.join(base, folder, 'User/settings.json'))).filter(([key]) => TAKEN.test(key));
			return settings.length ? [{ name, settings }] : [];
		} catch { return []; }
	});
}

/**
 * `root`: the open folder. `account()`: what is known of the account, `signIn()` asks the window's agent for it when it
 * runs. `begin({ text, images, free })` gives the chat its first message.
 */
function createHome(context, { root, models, account, send, begin, output, onAccount }) {
	const { globalState } = context;
	const pendingFile = path.join(context.globalStorageUri.fsPath, 'first-message.json');
	const defaultParent = () => globalState.get('home.parent') ?? path.join(os.homedir(), 'PiPilot Projects');
	let panel, view = 'home', known, signingIn, imported, helper;
	const post = message => panel?.webview.postMessage(message);
	const state = async () => {
		const recent = await vscode.commands.executeCommand('_pipilot.recentFolders').then(found => found ?? [], () => []);
		return {
			type: 'state', view, mac: process.platform === 'darwin', separator: path.sep,
			folder: root && { name: path.basename(root), path: root },
			recent: recent.filter(folder => folder !== root).slice(0, 8).map(folder => ({ name: path.basename(folder), path: folder, where: path.dirname(folder).replace(os.homedir(), '~') })),
			parent: defaultParent(), home: os.homedir(), account: account() ?? known, signingIn,
			theme: vscode.workspace.getConfiguration('workbench').get('colorTheme'), freely: vscode.workspace.getConfiguration('pipilot').get('autoApprove') === true,
			models: await models.page(), onStart: vscode.workspace.getConfiguration('pipilot').get('welcome') !== false,
			editors: editorsHere().map(({ name, settings }) => ({ name, count: settings.length })), imported,
			tried: globalState.get('home.tried', []), seen: globalState.get('home.news'), setUp: globalState.get('home.setUp') === true, news,
		};
	};
	const show = async () => { if (panel) post(await state()); };

	/** Without a folder no agent runs in the window: one is started in an empty folder, only to sign in. */
	function askAccount(message) {
		if (root && vscode.workspace.isTrusted) { send(message); return; }
		if (!helper) {
			const empty = path.join(context.globalStorageUri.fsPath, 'signing-in');
			fs.mkdirSync(empty, { recursive: true });
			const child = helper = cp.spawn(process.execPath, [path.join(__dirname, 'engine.js'), empty], { cwd: empty, stdio: ['pipe', 'pipe', 'pipe'] });
			child.stdin.on('error', () => {});
			child.stderr.on('data', data => output.append(data.toString()));
			child.on('error', error => output.appendLine(error.message));
			child.on('exit', () => { if (helper === child) helper = undefined; });
			readline.createInterface({ input: child.stdout }).on('line', line => {
				let said;
				try { said = JSON.parse(line); } catch { return; }
				heard(said);
				if (said.type === 'account' || said.type === 'signInUrl') onAccount?.(said);
				// Signed in, or known not to be: it has no more to do until the person asks again.
				if (said.type === 'account' && (said.signedIn || !signingIn)) { helper = undefined; child.kill(); }
			});
		}
		helper.stdin.write(`${JSON.stringify(message)}\n`);
	}
	/** What an agent said that this page shows. */
	function heard(message) {
		if (message.type === 'signInUrl') { signingIn = { url: message.url }; show(); }
		if (message.type === 'account') { known = { signedIn: message.signedIn === true, error: message.error }; signingIn = undefined; show(); }
	}

	/** Makes or takes the folder, keeps the message for the window that opens there, and opens it. */
	async function build({ text, images = [], parent, name, existing, free, own }) {
		const request = String(text ?? '').trim().slice(0, LONGEST);
		if (!request) return;
		if (own) await models.choose(own);
		let folder;
		if (existing) {
			folder = path.resolve(String(existing));
			if (!fs.statSync(folder).isDirectory()) throw new Error('That is not a folder.');
		} else {
			const where = String(parent || defaultParent()).replace(/^~(?=$|[/\\])/, os.homedir());
			if (!path.isAbsolute(where)) throw new Error('Choose the folder your project goes in.');
			const own = cleanName(name) ?? 'my-app';
			folder = freeFolder(where, own);
			fs.mkdirSync(folder, { recursive: true });
			await globalState.update('home.parent', where);
		}
		if (!fs.readdirSync(folder).length) await vscode.commands.executeCommand('_pipilot.trustNewFolder', folder).then(undefined, error => output.appendLine(`Trust: ${error.message}`));
		const message = { text: request, images: images.slice(0, 6).map(({ type, data }) => ({ type: String(type), data: String(data) })), free: free === true };
		if (root && path.relative(root, folder) === '') { await begin(message); return; }
		fs.mkdirSync(path.dirname(pendingFile), { recursive: true });
		fs.writeFileSync(pendingFile, JSON.stringify({ ...message, folder, at: Date.now() }), { mode: 0o600 });
		await globalState.update('home.setUp', true);
		await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), { forceReuseWindow: true });
	}
	/** The message the last window left for this folder: given once, and never to another folder or much later. */
	async function takeUp() {
		if (!root) return;
		let left;
		try { left = JSON.parse(fs.readFileSync(pendingFile, 'utf8')); } catch { return; }
		if (path.relative(left.folder, root) !== '') { if (Date.now() - left.at > 3_600_000) fs.rmSync(pendingFile, { force: true }); return; }
		const go = async () => {
			fs.rmSync(pendingFile, { force: true });
			if (Date.now() - left.at < 3_600_000) await begin(left);
		};
		if (vscode.workspace.isTrusted) await go(); else context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => go().catch(error => output.appendLine(error.message))));
		return true;
	}

	async function findModels(id) {
		try { post({ type: 'found', id, models: await models.find(id) }); } catch (error) { post({ type: 'found', id, error: error.message }); }
	}

	const actions = {
		ready: async () => { await show(); if (!account() && !known) askAccount({ type: 'account' }); },
		view: ({ view: wanted }) => { if (VIEWS.includes(wanted)) { view = wanted; if (view === 'news') globalState.update('home.news', news[0].id); } },
		build,
		ask: async ({ text, images, free, own }) => { if (own) await models.choose(own); await begin({ text: String(text).slice(0, LONGEST), images, free: free === true }); },
		pickParent: async () => { const [picked] = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: 'Put It Here', title: 'Where Should New Projects Go?', defaultUri: vscode.Uri.file(fs.existsSync(defaultParent()) ? defaultParent() : os.homedir()) }) ?? []; if (picked) post({ type: 'parent', path: picked.fsPath }); },
		pickExisting: async () => { const [picked] = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: 'Build Here', title: 'Choose a Project Folder' }) ?? []; if (picked) post({ type: 'existing', path: picked.fsPath, name: path.basename(picked.fsPath) }); },
		openRecent: async ({ path: folder, newWindow }) => { const recent = await vscode.commands.executeCommand('_pipilot.recentFolders') ?? []; if (recent.includes(folder)) await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), newWindow ? { forceNewWindow: true } : { forceReuseWindow: true }); },
		signIn: () => { signingIn = signingIn?.url ? signingIn : {}; show(); askAccount({ type: 'signIn' }); },
		openLink: ({ url }) => { if (signingIn?.url === url) vscode.env.openExternal(vscode.Uri.parse(url, true)); },
		copyLink: ({ url }) => vscode.env.clipboard.writeText(String(url)),
		theme: async ({ value }) => { if (THEMES.includes(value)) await vscode.workspace.getConfiguration('workbench').update('colorTheme', value, vscode.ConfigurationTarget.Global); await show(); },
		freely: ({ value }) => vscode.workspace.getConfiguration('pipilot').update('autoApprove', value === true, vscode.ConfigurationTarget.Global),
		onStart: ({ value }) => vscode.workspace.getConfiguration('pipilot').update('welcome', value === true, vscode.ConfigurationTarget.Global),
		bring: async ({ name }) => {
			const from = editorsHere().find(editor => editor.name === name);
			let count = 0;
			for (const [key, value] of from?.settings ?? []) try { await vscode.workspace.getConfiguration().update(key, value, vscode.ConfigurationTarget.Global); count++; } catch (error) { output.appendLine(`${key}: ${error.message}`); }
			imported = { name, count };
			await show();
		},
		// Models. A key comes from the page once and is never sent back to it.
		model: ({ id }) => models.choose(id),
		key: async ({ id, key }) => { await models.setKey(id, key); if (key) await findModels(id); },
		findModels: ({ id }) => findModels(id),
		addModel: async ({ provider, model, context }) => { await models.add({ provider, model, context }); },
		removeModel: ({ id }) => models.remove(id),
		addProvider: async ({ name, kind, baseUrl, key }) => { const id = await models.addProvider({ name, kind, baseUrl, key }); post({ type: 'providerAdded', id }); await findModels(id); },
		removeProvider: ({ id }) => models.removeProvider(id),
		getKey: ({ id }) => { const address = models.provider(id)?.keyUrl; if (address) vscode.env.openExternal(vscode.Uri.parse(address)); },
		setUpDone: async () => { await globalState.update('home.setUp', true); await globalState.update('home.news', news[0].id); view = 'home'; await show(); },
		tried: async ({ step }) => { const tried = globalState.get('home.tried', []); if (typeof step === 'string' && step.length < 40 && !tried.includes(step)) await globalState.update('home.tried', [...tried, step]); await show(); },
		command: async ({ command }) => { if (COMMANDS.has(command)) await vscode.commands.executeCommand(command); },
	};

	function use(shown) {
		// One coming back from the last session while a fresh one is there, which already closes it.
		if (panel && panel !== shown) { shown.dispose(); return; }
		panel = shown;
		const { webview } = shown;
		shown.iconPath = { light: vscode.Uri.joinPath(media, 'tab-light.svg'), dark: vscode.Uri.joinPath(media, 'tab-dark.svg') };
		webview.options = { enableScripts: true, localResourceRoots: [media] };
		webview.onDidReceiveMessage(async message => {
			try { if (Object.hasOwn(actions, message.type)) await actions[message.type](message); } catch (error) { output.appendLine(`Welcome: ${error.stack}`); post({ type: 'failed', text: error.message }); }
		});
		shown.onDidDispose(() => { if (panel === shown) { panel = undefined; helper?.kill(); helper = undefined; signingIn = undefined; } });
		shown.onDidChangeViewState(() => { if (shown.visible) show(); });
		const nonce = crypto.randomBytes(16).toString('hex');
		const uri = file => webview.asWebviewUri(vscode.Uri.joinPath(media, file));
		webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data: blob:; font-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'"><title>Welcome</title><style>@font-face{font-family:"PiPilot Sans";src:url("${uri('fonts/sans-400.ttf')}");font-weight:400}@font-face{font-family:"PiPilot Sans";src:url("${uri('fonts/sans-600.ttf')}");font-weight:600}@font-face{font-family:"PiPilot Display";src:url("${uri('fonts/display-700.ttf')}");font-weight:700}</style><link rel="stylesheet" href="${uri('home.css')}"></head><body data-logo="${uri('logo.svg')}"><script nonce="${nonce}" src="${uri('render.js')}"></script><script nonce="${nonce}" src="${uri('home.js')}"></script></body></html>`;
	}
	function open(wanted = 'home') {
		view = wanted;
		if (view === 'news') globalState.update('home.news', news[0].id);
		if (panel) { panel.reveal(); show(); return; }
		closeSleeping(vscode, 'pipilot.home');
		use(vscode.window.createWebviewPanel('pipilot.home', 'Welcome', vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] }));
	}
	/** On the first start the set-up, after an update what is new, and the start page in a window without a folder. */
	async function start() {
		if (await takeUp()) return;
		const settings = vscode.workspace.getConfiguration('pipilot');
		if (settings.get('welcome') === false) return;
		if (!globalState.get('home.setUp')) { open('setup'); return; }
		if (globalState.get('home.news') !== news[0].id) { open('news'); return; }
		// Files that came back from the last time stay in front.
		if (!root && !panel && !vscode.window.tabGroups.all.some(group => group.tabs.length)) open();
	}

	context.subscriptions.push(
		vscode.window.registerWebviewPanelSerializer('pipilot.home', { deserializeWebviewPanel: async shown => use(shown) }),
		vscode.commands.registerCommand('pipilot.home', () => open()),
		vscode.commands.registerCommand('pipilot.tour', () => open('tour')),
		vscode.commands.registerCommand('pipilot.whatsNew', () => open('news')),
		vscode.commands.registerCommand('pipilot.models', () => open('models')),
		vscode.commands.registerCommand('pipilot.setUp', () => open('setup')),
		vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('workbench.colorTheme') || event.affectsConfiguration('pipilot')) show(); }),
		{ dispose: () => helper?.kill() },
	);
	return { start, heard, open, show, askAccount };
}

module.exports = { createHome, cleanName, freeFolder, readSettings, editorsHere };
