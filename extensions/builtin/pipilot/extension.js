// PiPilot in the IDE: the chat view and its engine process (engine.js, built from extensions/pipilot-engine).
const vscode = require('vscode');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const Changes = require('./changes.js');
const ChatHost = require('./chat-host.js');
const ide = require('./ide.js');
const documents = require('./documents.js');
const { fenced } = require('./free-ai.js');
const { createHome } = require('./home.js');
const { Models } = require('./models.js');
const { pdf } = require('./pdf.js');
const preview = require('./preview.js');
const AlwaysOn = require('./always.js');
const Computer = require('./computer.js');
const Hold = require('./hold.js');
const Cloud = require('./cloud.js');

/** What the agent on this computer says about the conversation it works on. */
const LOCAL = new Set(['user', 'text', 'tool', 'toolResult', 'permission', 'question', 'error', 'notice', 'busy', 'queued', 'unqueued', 'delivered', 'returned', 'queueOrder', 'doing', 'history', 'title']);

exports.activate = context => {
	const output = vscode.window.createOutputChannel('PiPilot');
	preview.setOutput(output);
	const browser = preview.setUp(context, async ({ text, picture, question, size }) => { await showChat(); if (question !== undefined && !cloud.attached) freeAnswer(question, text, size); else post(picture ? { type: 'image', url: picture } : { type: 'quote', text }); }, siteCode);
	const root = vscode.workspace.workspaceFolders?.find(folder => folder.uri.scheme === 'file')?.uri.fsPath;
	// Not for a home or root folder: recording those would read the whole disk.
	const changes = root && root !== os.homedir() && path.dirname(root) !== root ? new Changes(root, context.globalStorageUri.fsPath) : undefined;
	const hold = new Hold(new Computer(output));
	const computerOn = () => vscode.workspace.getConfiguration('pipilot').get('computerUse') === true;
	const models = new Models(context, async () => { post(models.menu()); home.show(); always.renew(); if (engine) send(await models.forAgent()); });
	const home = createHome(context, {
		root, output, models, send: message => send(message), account: () => chat.state.account && { signedIn: chat.state.account.signedIn, error: chat.state.account.error },
		// Asked for the agent's chat in a window without a project.
		onAccount: message => chat.post(message),
		begin: async ({ text, images = [], free }) => { always.leave(); await showChat(); const message = { text, images, mode: 'agent' }; if (free) await askFree(message); else { written.set(text, message); await prompt(message); } },
	});
	const inlineEdits = new Map();
	const siteCodes = new Map();
	let editId = 0;
	let busy = false;
	let engine;
	/** Messages for an agent that does not know its model yet. */
	let held;
	let tab;
	const chat = new ChatHost((message, view) => fromChat(message, view).catch(error => {
		output.appendLine(`${message.type}: ${error.stack}`);
		// A message must not vanish without a word.
		post({ type: 'error', text: `That did not work: ${error.message}` });
	}));
	/** What the project's agent says goes behind the always-on agent's chat while that is on the screen. */
	const post = message => (always.aside && !ChatHost.shared(message.type) ? always.aside : chat).post(message);
	const showChat = () => tab ? tab.reveal(undefined, false) : vscode.commands.executeCommand('pipilot.chat.focus');
	// The preview that the chat's tab covered to ask something: it comes back once that is answered.
	let covered;
	const autoApprove = () => vscode.workspace.getConfiguration('pipilot').get('autoApprove') === true;
	// Set when the agent is to open a saved chat: called once it is in the chat.
	let opened;
	const cloud = new Cloud({
		context, root, changes, chat, output, showChat, showChanges,
		engine: message => { if (root && vscode.workspace.isTrusted) send(message); else cloud.receive({ ...message, status: 0 }); },
		chatVisible: () => tab ? tab.visible : side?.visible === true,
		openChat: id => new Promise(resolve => { chat.reset(); if (!id) { send({ type: 'newChat' }); resolve(); return; } opened = resolve; setTimeout(resolve, 5000); send({ type: 'open', id }); }),
	});
	let side;
	const always = new AlwaysOn({
		context, output, chat, models, hold, showChat, browser, computerUse: computerOn, autoApprove, cloud: () => cloud, askAccount: message => home.askAccount(message),
		ide: (folder, kind, input) => ide(context, folder, kind, input),
		chatVisible: () => tab ? tab.visible : side?.visible === true,
	});
	/** The agent's question to the free AI that waits for its answer, and what goes along with the next one. */
	let freeTurn, freeFiles = { attach: [], attached: [] };
	const compactAt = () => vscode.workspace.getConfiguration('pipilot').get('freeAi.compactAt');
	/** An answer from the free AI: for the agent that waits for it, or the beginning of its work. */
	function freeAnswer(question, text, size) {
		if (freeTurn !== undefined) { send({ type: 'answer', id: freeTurn, value: { text, size } }); freeTurn = undefined; return; }
		if (!root || !vscode.workspace.isTrusted) { post({ type: 'quote', text }); return; }
		send({ type: 'freeAnswer', question, text, size, mode: 'agent' });
	}
	const showComputer = () => post({ type: 'computerUse', value: computerOn() });

	function send(message) {
		// The agent and previews run code from the folder: never before the person trusts it.
		if (!root || !vscode.workspace.isTrusted) return;
		if (!engine) {
			// The app's own Bun, so the agent needs nothing installed.
			engine = cp.spawn(process.execPath, [path.join(__dirname, 'engine.js'), root], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
			const child = engine;
			child.stdin.on('error', () => {});
			child.stderr.on('data', data => output.append(data.toString()));
			readline.createInterface({ input: child.stdout }).on('line', line => { try { receive(JSON.parse(line)); } catch (error) { output.appendLine(`${error.message}: ${line.slice(0, 200)}`); } });
			const ended = detail => { if (engine !== child) return; engine = undefined; busy = false; hold.release('project'); cloud.engineEnded(); for (const done of inlineEdits.values()) done({ error: 'The agent stopped.' }); inlineEdits.clear(); for (const done of siteCodes.values()) done(); siteCodes.clear(); post({ type: 'error', text: `The agent stopped (${detail}). Send a message to start it again.` }); post({ type: 'busy', busy: false }); };
			child.on('error', error => ended(error.message));
			child.on('exit', code => ended(`exit ${code}`));
			send({ type: 'autoApprove', value: autoApprove() });
			send({ type: 'computerUse', value: computerOn() });
			held = [];
			models.forAgent().catch(error => { output.appendLine(`Models: ${error.message}`); }).then(chosen => { if (engine !== child) return; const waited = held ?? []; held = undefined; for (const next of chosen ? [chosen, ...waited] : waited) send(next); });
		}
		// The chosen model's key comes from the keychain, which takes a moment: a message must not go to another one.
		if (held) { held.push(message); return; }
		engine.stdin.write(`${JSON.stringify(message)}\n`);
	}

	async function showChanges() {
		try { post({ type: 'changes', files: await changes?.list() ?? [] }); } catch (error) { output.appendLine(`Changes: ${error.message}`); }
	}
	const fileUri = file => vscode.Uri.file(path.join(root, file));
	const beforeUri = file => vscode.Uri.from({ scheme: 'pipilot-before', path: `/${file}`, query: changes.base });
	const reviewFile = async entry => {
		if (!entry) return;
		const after = entry.status === 'D' ? vscode.Uri.from({ scheme: 'pipilot-before', path: `/${entry.path}` }) : fileUri(entry.path);
		await vscode.commands.executeCommand('vscode.diff', beforeUri(entry.path), after, `${path.basename(entry.path)} (PiPilot changes)`, { preview: false });
	};
	async function undo(file) {
		const skipped = await changes.undo(file);
		await showChanges();
		if (skipped.length) vscode.window.showInformationMessage(`Not undone, because you edited it since: ${skipped.join(', ')}`);
	}

	/** A code that signs PiPilot's website in once as the person in the chat; none when nobody is. */
	function siteCode() {
		if (!root || !vscode.workspace.isTrusted) return Promise.resolve();
		return new Promise(resolve => {
			const id = crypto.randomUUID();
			siteCodes.set(id, resolve);
			setTimeout(() => { if (siteCodes.delete(id)) resolve(); }, 45_000);
			send({ type: 'siteCode', id });
		});
	}

	async function editSelection() {
		const editor = vscode.window.activeTextEditor;
		if (!editor || !root) return;
		if (!vscode.workspace.isTrusted) { vscode.commands.executeCommand('workbench.trust.manage'); return; }
		const { document } = editor;
		const range = editor.selection.isEmpty ? document.lineAt(editor.selection.active.line).range : new vscode.Range(editor.selection.start, editor.selection.end);
		const instruction = await vscode.window.showInputBox({ title: 'Edit with PiPilot', prompt: editor.selection.isEmpty ? 'Changes the current line' : `Changes the ${range.end.line - range.start.line + 1} selected lines`, placeHolder: 'What should change?' });
		if (!instruction?.trim()) return;
		const id = ++editId;
		const { version } = document;
		const whole = document.getText();
		const [from, to] = [document.offsetAt(range.start), document.offsetAt(range.end)];
		const answer = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'PiPilot is editing', cancellable: true }, (_, cancel) => new Promise(resolve => {
			inlineEdits.set(id, resolve);
			cancel.onCancellationRequested(() => send({ type: 'cancelInlineEdit', id }));
			send({ type: 'inlineEdit', id, instruction, path: vscode.workspace.asRelativePath(document.uri), language: document.languageId, before: whole.slice(Math.max(0, from - 6000), from), selection: whole.slice(from, to), after: whole.slice(to, to + 3000) });
		}));
		if (answer.error) { if (answer.error !== 'cancelled') vscode.window.showErrorMessage(answer.error); return; }
		if (document.version !== version) { vscode.window.showWarningMessage('The file changed while PiPilot was working, so the edit was not applied. Try again.'); return; }
		const edit = new vscode.WorkspaceEdit();
		edit.replace(document.uri, range, document.eol === vscode.EndOfLine.CRLF ? answer.text.replace(/\r?\n/g, '\r\n') : answer.text);
		await vscode.workspace.applyEdit(edit);
		const applied = document.version;
		if (await vscode.window.showInformationMessage('PiPilot changed the selected code.', 'Keep', 'Undo') !== 'Undo') return;
		if (document.version !== applied) { vscode.window.showWarningMessage('You edited the file since, so use Undo in the editor instead.'); return; }
		const back = new vscode.WorkspaceEdit();
		back.replace(document.uri, new vscode.Range(range.start, document.positionAt(to + document.getText().length - whole.length)), whole.slice(from, to));
		await vscode.workspace.applyEdit(back);
	}

	async function receive(message) {
		if (cloud.receive(message)) return;
		if (message.type === 'account') cloud.signedIn(message.signedIn === true);
		// The chat shows the agent in the cloud: what the one here still says about its own work is not part of it.
		if (cloud.attached && LOCAL.has(message.type)) return;
		if (message.type === 'openPreview') {
			let value;
			try {
				const targets = preview.targetsFor(root);
				const target = message.target ?? targets[0];
				if (!target) value = 'This project has nothing to preview yet: no Expo, Electron or web app was found.';
				else {
					await preview.open(root, target);
					value = `The ${preview.TARGETS[target].label} preview is open in the IDE and the person can see it.${target === 'web' ? '' : ' Give it a second, then use action "screen".'}`;
				}
			} catch (error) { value = `The preview did not open: ${error.message}`; }
			send({ type: 'answer', id: message.id, value });
			return;
		}
		if (message.type === 'freeTurn') {
			freeTurn = message.id;
			if (message.first && !message.again) post({ type: 'notice', text: 'Your request is in Duck.ai’s message box, with your project’s details. PiPilot does the work and prepares each next message.' });
			const { attach, attached } = freeFiles;
			freeFiles = { attach: [], attached: [] };
			attach.push(...message.images.map(({ type, data }, index) => ({ name: `picture-${index + 1}.${type.split('/')[1]}`, type, data })));
			for (const { name, text } of message.long) attach.push({ name, type: 'application/pdf', data: pdf(text).toString('base64') });
			await browser.freeAi({ attach, auto: true, ...message.first ? { fresh: true, about: { ...message.about, attached } } : { text: message.text } });
			return;
		}
		if (message.type === 'browser') { send({ type: 'answer', id: message.id, value: await hold.browser('project', () => browser.use(root, message.request)) }); return; }
		if (message.type === 'computer') { send({ type: 'answer', id: message.id, value: await hold.computer('project', message.request) }); return; }
		if (message.type === 'ide') { send({ type: 'answer', id: message.id, value: await ide(context, root, message.kind, message.input) }); return; }
		home.heard(message);
		if (message.type === 'siteCode') { siteCodes.get(message.id)?.(message.code); siteCodes.delete(message.id); return; }
		if (message.type === 'inlineEdit') { inlineEdits.get(message.id)?.(message); inlineEdits.delete(message.id); return; }
		if (message.type === 'busy') {
			busy = message.busy;
			if (!busy) { freeTurn = undefined; browser.freeOver(); }
			if (!busy) { showChanges(); hold.release('project'); }
			// Finished behind another tab: mark this one. A moment later, as the agent may have just switched tabs.
			if (!busy) setTimeout(() => { if (tab && !busy && !tab.visible) tab.title = '● PiPilot'; }, 600);
		}
		if (message.type === 'history') { chat.reset(message.events, message.title); opened?.(); opened = undefined; return; }
		if (always.shown && (message.type === 'permission' || message.type === 'question')) {
			post(message);
			vscode.window.showInformationMessage('PiPilot has a question in your project.', 'Open').then(choice => { if (choice) { always.leave(); showChat(); } });
			return;
		}
		if (message.type === 'permission' || message.type === 'question') { if (tab && !tab.visible) covered = preview.shown(); if (!tab?.visible) showChat(); }
		post(message);
	}

	function useTab(panel) {
		tab?.dispose();
		tab = panel;
		// A tab that comes back from the last session may still say that something finished.
		panel.title = 'PiPilot';
		panel.iconPath = { light: vscode.Uri.joinPath(context.extensionUri, 'media/tab-light.svg'), dark: vscode.Uri.joinPath(context.extensionUri, 'media/tab-dark.svg') };
		const attached = chat.attach(panel.webview, 'tab');
		panel.onDidChangeViewState(() => { if (panel.visible) panel.title = 'PiPilot'; });
		panel.onDidDispose(() => { attached.dispose(); if (tab === panel) tab = undefined; });
	}

	let files;
	/** Project files and folders for the @ menu, the open ones first. */
	async function findFiles(query) {
		if (!root) return [];
		if (!files) {
			files = vscode.workspace.findFiles('**/*', '**/{node_modules,.git,dist,build,out,target,.next,.expo,.shipvo,vendor}/**', 8000).then(found => found.map(uri => path.relative(root, uri.fsPath).split(path.sep).join('/')));
			// Read again for the next question: files come and go while the agent works.
			setTimeout(() => { files = undefined; }, 15_000);
		}
		const all = await files;
		const open = vscode.window.tabGroups.all.flatMap(group => group.tabs).map(({ input }) => input?.uri?.scheme === 'file' ? path.relative(root, input.uri.fsPath).split(path.sep).join('/') : undefined).filter(file => file && !file.startsWith('..'));
		const folders = [...new Set(all.flatMap(file => file.split('/').slice(0, -1).map((_, i, parts) => `${parts.slice(0, i + 1).join('/')}/`)))];
		const wanted = query.toLowerCase();
		const score = file => {
			const lower = file.toLowerCase();
			const name = lower.replace(/\/$/, '').split('/').pop();
			if (!wanted) return open.includes(file) ? 3 : lower.includes('/') ? 0.1 : 1;
			if (name.startsWith(wanted)) return 4;
			if (name.includes(wanted)) return 3;
			if (lower.includes(wanted)) return 2;
			let at = 0;
			for (const letter of lower) if (letter === wanted[at]) at++;
			return at === wanted.length ? 1 : 0;
		};
		return [...new Set([...open, ...all, ...folders])].map(file => ({ file, score: score(file) + (open.includes(file) ? 0.5 : 0) - file.length / 1000 })).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score).slice(0, 9).map(({ file }) => file);
	}

	async function pickFiles(view) {
		const picked = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: 'Attach', title: 'Attach Pictures, PDFs and Documents' });
		if (picked?.length) view.webview.postMessage({ type: 'attach', paths: picked.map(uri => uri.fsPath) });
	}
	/** The files a message names, or undefined after the person was told which one cannot go; their message can be edited and sent again. */
	function readFiles(files = [], message) {
		try { return files.map(file => ({ file, ...documents.read(String(file)) })); } catch (error) { refuse(message, `${error.message}.`); return; }
	}
	const refuse = (text, why) => { post({ type: 'user', text: String(text), images: [], mode: 'agent' }); post({ type: 'error', text: why }); };
	/** A message with its files: the agent here opens them itself, one in the cloud gets their text. */
	function withFiles(text, files, away) {
		const read = readFiles(files, text);
		if (!read?.length) return read && text;
		if (away) {
			const none = read.find(({ text }) => text === undefined);
			if (none) { refuse(text, `${none.name} cannot go to the cloud yet. Attach its text, or work on it here.`); return; }
			return `${text}\n\n${read.map(({ name, text }) => `Attached ${name}:\n${fenced(text.slice(0, 60_000))}`).join('\n\n')}`;
		}
		return `${text}\n\n${read.map(({ file, name, text, office }) => {
			if (!office) return `Attached: ${file}`;
			const folder = path.join(context.globalStorageUri.fsPath, 'attached');
			fs.mkdirSync(folder, { recursive: true });
			const copy = path.join(folder, `${Date.now()}-${name}.txt`);
			fs.writeFileSync(copy, text);
			return `Attached: ${name}, its text is in ${copy}`;
		}).join('\n')}`;
	}
	/** Messages as they were written, by what was sent: a refused one goes to the free AI with its files. */
	const written = new Map();
	/** A message for the free AI. The pictures and PDFs go in its file box, and the text of the others in the message. */
	async function askFree(message) {
		const { text, images = [], files } = written.get(message.text) ?? message;
		const read = readFiles(files, text);
		if (!read) return;
		const attach = read.filter(({ type }) => type).map(({ name, type, picture, pdf: document }) => ({ name, type, data: (picture ?? document).toString('base64') }));
		const attached = [];
		for (const { name, text: words } of read.filter(({ text }) => text !== undefined)) {
			// A long document goes in the file box, which takes only pictures and PDFs.
			if (words.length <= 5000) attached.push({ name, text: words }); else { attach.push({ name: `${name}.pdf`, type: 'application/pdf', data: pdf(words).toString('base64') }); attached.push({ name, text: `The whole text is in the attached ${name}.pdf. It begins:\n${words.slice(0, 800)}` }); }
		}
		// Without a project there is nothing to work on: it is a chat there.
		if (!root || !vscode.workspace.isTrusted) { browser.freeAi({ about: { request: String(text), attached }, attach }); return; }
		freeFiles = { attach, attached };
		await prompt({ text: String(text), images, mode: message.mode, free: { compactAt: compactAt() }, replaces: message.text, again: chat.story.findLast(({ type }) => type === 'user' || type === 'text')?.text === message.text });
	}
	/** Gives the agent a prompt, for whichever model. */
	async function prompt(message) {
		chat.draft = { text: '', mode: message.mode };
		// The agent reads files from disk: unsaved edits would be lost or overwritten.
		await vscode.workspace.saveAll(false);
		if (!busy) await changes?.begin().catch(error => output.appendLine(`Changes: ${error.message}`));
		// The message box keeps to what answers now, also when the Welcome tab asked.
		post({ type: 'free', value: !!message.free });
		send({ type: 'prompt', ...message });
	}

	async function insertCode(text) {
		const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
		if (editor) await editor.edit(edit => edit.replace(editor.selection, text));
		else await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: text }));
	}

	const selection = () => {
		const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors.find(visible => !visible.selection.isEmpty);
		if (!editor || editor.selection.isEmpty) return;
		const { selection: range, document } = editor;
		return `@${vscode.workspace.asRelativePath(document.uri)} lines ${range.start.line + 1}-${range.end.line + 1}\n\`\`\`${document.languageId}\n${document.getText(range)}\n\`\`\`\n`;
	};

	async function fromChat(message, view) {
		if (message.type === 'tier') always.tier(message.value);
		if (always.shown && await always.fromChat(message, (text, files) => withFiles(text, files))) return;
		if (message.type === 'freeAi') { await askFree(message); return; }
		if (cloud.attached) {
			switch (message.type) {
				case 'prompt': { const text = withFiles(String(message.text), message.files, true); if (text === undefined) return; chat.draft = { text: '', mode: message.mode }; cloud.send({ type: 'prompt', text, images: message.images, mode: message.mode }); return; }
				case 'answer': post({ type: 'answered', id: message.id, value: message.value }); cloud.send({ type: 'answer', id: message.id, value: message.value }); return;
				case 'stop': case 'unqueue': cloud.send(message); return;
				// The agent there does not know these.
				case 'sendNow': case 'takeBack': case 'reorder': return;
				// The agent there names files by their place in the sandbox.
				case 'openFile': message = { ...message, path: String(message.path).replace(/^\/work\//, '') }; break;
				case 'open': cloud.detach(); break;
			}
		}
		switch (message.type) {
			case 'ready':
				always.strip();
				chat.open(view, { hasFolder: !!root, trusted: vscode.workspace.isTrusted, folder: root && path.basename(root) });
				post({ type: 'autoApprove', value: autoApprove() });
				showComputer();
				post(models.menu());
				if (!chat.state.account) send({ type: 'account' });
				break;
			case 'draft': chat.draft = { text: String(message.text), mode: message.mode }; break;
			case 'files': view.webview.postMessage({ type: 'files', query: message.query, files: await findFiles(String(message.query)) }); break;
			case 'pickImages': await pickFiles(view); break;
			case 'folders': {
				// Named by its path in the project, as typing @ does.
				const inside = message.paths.map(String).filter(folder => root && !path.relative(root, folder).startsWith('..') && !path.isAbsolute(path.relative(root, folder)));
				if (inside.length) view.webview.postMessage({ type: 'quote', text: `${inside.map(folder => `@${path.relative(root, folder).replaceAll('\\', '/') || '.'}/`).join(' ')} ` });
				if (inside.length < message.paths.length) vscode.window.showInformationMessage('That folder is outside this project. Open it as a project to work in it, or drop its files.');
				break;
			}
			case 'addSelection': {
				const text = selection();
				if (text) view.webview.postMessage({ type: 'quote', text });
				else vscode.window.showInformationMessage('Select some code in the editor first.');
				break;
			}
			case 'command': if (['pipilot.newChat', 'pipilot.preview', 'pipilot.freeAi', 'pipilot.home', 'pipilot.models', 'pipilot.openInTab', 'pipilot.openInSide', 'pipilot.signOut', 'workbench.action.files.openFolder', 'workbench.trust.manage'].includes(message.command)) vscode.commands.executeCommand(message.command); break;
			case 'openExternal': if (/^https:\/\//.test(message.url)) vscode.env.openExternal(vscode.Uri.parse(message.url)); break;
			case 'copy': vscode.env.clipboard.writeText(String(message.text)); break;
			case 'insert': await insertCode(String(message.text)); break;
			case 'openFile': {
				const file = path.resolve(root, String(message.path));
				if (file.startsWith(root + path.sep)) vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true }).then(undefined, () => {});
				break;
			}
			case 'autoApprove': vscode.workspace.getConfiguration('pipilot').update('autoApprove', message.value === true, vscode.ConfigurationTarget.Global); break;
			case 'computerUse': vscode.workspace.getConfiguration('pipilot').update('computerUse', message.value === true, vscode.ConfigurationTarget.Global); break;
			case 'prompt': {
				const text = withFiles(String(message.text), message.files);
				if (text === undefined) break;
				if (message.files?.length || message.images?.length) written.set(text, message);
				await prompt({ text, images: message.images, mode: message.mode });
				break;
			}
			case 'answer': post({ type: 'answered', id: message.id, value: message.value }); send(message); covered?.reveal(); covered = undefined; break;
			// One tab per file: the native workbench has no multi-file diff.
			case 'reviewAll': for (const entry of (changes?.files ?? []).slice(0, 12)) await reviewFile(entry); break;
			case 'reviewFile': await reviewFile(changes?.files?.find(({ path: file }) => file === message.path)); break;
			case 'keepChanges': await changes.keep(); showChanges(); break;
			case 'undoChanges': if (!busy) await undo(message.path); break;
			case 'cloudStart': { const text = withFiles(String(message.text ?? ''), message.files, true); if (text !== undefined) await cloud.start({ text, images: message.images ?? [], mode: message.mode }); break; }
			case 'cloudBack': await cloud.bringBack(); break;
			case 'cloudOpen': if (cloud.run) await cloud.open(cloud.run); break;
			case 'cloudDelete': await cloud.remove(); break;
			case 'model': await models.choose(message.id); break;
			case 'tier': if (models.chosen) await models.choose(); send(message); break;
			case 'account': case 'stop': case 'unqueue': case 'sendNow': case 'takeBack': case 'reorder': case 'sessions': case 'open': case 'deleteChat': case 'renameChat': case 'signIn': send(message); break;
		}
	}

	context.subscriptions.push(
		output,
		vscode.window.registerWebviewViewProvider('pipilot.chat', {
			resolveWebviewView(view) { side = view; const attached = chat.attach(view.webview, 'side'); view.onDidDispose(() => attached.dispose()); },
		}, { webviewOptions: { retainContextWhenHidden: true } }),
		vscode.window.registerWebviewPanelSerializer('pipilot.chatTab', { deserializeWebviewPanel: async panel => useTab(panel) }),
		vscode.commands.registerCommand('pipilot.openInTab', () => {
			if (tab) { tab.reveal(); return; }
			useTab(vscode.window.createWebviewPanel('pipilot.chatTab', 'PiPilot', vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true }));
			// The same conversation twice on one screen helps nobody.
			vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
		}),
		vscode.commands.registerCommand('pipilot.openInSide', () => { tab?.dispose(); vscode.commands.executeCommand('pipilot.chat.focus'); }),
		vscode.workspace.onDidGrantWorkspaceTrust(() => { post({ type: 'trusted' }); send({ type: 'account' }); }),
		vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('pipilot.autoApprove')) { if (engine) send({ type: 'autoApprove', value: autoApprove() }); post({ type: 'autoApprove', value: autoApprove() }); } if (event.affectsConfiguration('pipilot.agent')) always.show(); if (event.affectsConfiguration('pipilot.computerUse')) { if (engine) send({ type: 'computerUse', value: computerOn() }); always.renew(); always.show(); showComputer(); } }),
		vscode.workspace.registerTextDocumentContentProvider('pipilot-before', { provideTextDocumentContent: uri => uri.query ? changes.before(uri.path.slice(1)) : '' }),
		vscode.commands.registerCommand('pipilot.edit', editSelection),
		// Also what the Stop button of the bar over other apps runs.
		vscode.commands.registerCommand('pipilot.stop', () => { const who = hold.onComputer; if (who === 'lesson') return; if (who && who !== 'project') always.stop(who); else if (cloud.attached) cloud.send({ type: 'stop' }); else if (engine) send({ type: 'stop' }); }),
		vscode.commands.registerCommand('pipilot.newChat', () => { always.leave(); cloud.detach(); send({ type: 'newChat' }); chat.reset(); showChat(); }),
		vscode.commands.registerCommand('pipilot.history', async () => { always.leave(); await showChat(); send({ type: 'sessions' }); post({ type: 'showHistory' }); }),
		vscode.commands.registerCommand('pipilot.signIn', () => send({ type: 'signIn' })),
		vscode.commands.registerCommand('pipilot.signOut', () => { always.leave(); cloud.detach(); send({ type: 'signOut' }); chat.reset(); }),
		cloud,
		vscode.commands.registerCommand('pipilot.cloud.start', async () => { always.leave(); await showChat(); await cloud.start({ text: chat.draft.text, mode: chat.draft.mode }); }),
		vscode.commands.registerCommand('pipilot.cloud.refresh', () => cloud.refresh()),
		vscode.commands.registerCommand('pipilot.cloud.open', run => { always.leave(); return cloud.open(run ?? cloud.run); }),
		vscode.commands.registerCommand('pipilot.cloud.bringBack', async run => { always.leave(); await cloud.open(run ?? cloud.run); if (cloud.attached) await cloud.bringBack(); }),
		vscode.commands.registerCommand('pipilot.cloud.delete', run => cloud.remove(run)),
		// The always-on agent (always.js).
		always,
		vscode.window.registerWebviewPanelSerializer('pipilot.agentPage', { deserializeWebviewPanel: async panel => always.usePage(panel) }),
		vscode.commands.registerCommand('pipilot.agent.page', () => always.openPage()),
		vscode.commands.registerCommand('pipilot.agent.hidden', () => always.hidden()),
		vscode.commands.registerCommand('pipilot.agent.new', () => always.openPage({ routine: null })),
		vscode.commands.registerCommand('pipilot.agent.edit', row => always.openPage({ routine: row?.id ?? null })),
		vscode.commands.registerCommand('pipilot.agent.talk', () => always.talk()),
		vscode.commands.registerCommand('pipilot.agent.teach', () => always.teach()),
		vscode.commands.registerCommand('pipilot.agent.memory', () => always.openMemory()),
		vscode.commands.registerCommand('pipilot.agent.pause', () => always.pause(true)),
		vscode.commands.registerCommand('pipilot.agent.resume', () => always.pause(false)),
		vscode.commands.registerCommand('pipilot.agent.run', row => row && always.runNow(row.id)),
		vscode.commands.registerCommand('pipilot.agent.on', row => row && always.turn(row.id, true)),
		vscode.commands.registerCommand('pipilot.agent.off', row => row && always.turn(row.id, false)),
		vscode.commands.registerCommand('pipilot.agent.delete', row => row && always.deleteRoutine(always.routine(row.id))),
		vscode.commands.registerCommand('pipilot.agent.open', row => row && always.open(row.id)),
		vscode.commands.registerCommand('pipilot.agent.stop', row => row && always.stop(row.id)),
		vscode.commands.registerCommand('pipilot.agent.forget', row => row && always.forget(always.run(row.id))),
		// The buttons at the top right of the window.
		vscode.commands.registerCommand('pipilot.browser', () => browser.open(root).catch(error => output.appendLine(error.message))),
		vscode.commands.registerCommand('pipilot.browser.newTab', browser.newTab),
		vscode.commands.registerCommand('pipilot.freeAi', () => browser.freeAi()),
		vscode.commands.registerCommand('pipilot.freeAi.ask', () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor || editor.selection.isEmpty) { browser.freeAi(); return; }
const { selection: range, document } = editor;
			browser.freeAi({ about: { request: '', selection: { name: vscode.workspace.asRelativePath(document.uri, false), from: range.start.line + 1, to: range.end.line + 1, text: document.getText(range), language: document.languageId } } });
		}),
		...['address', 'reload', 'find', 'back', 'forward', 'in', 'out', 'actual', 'tools', 'console', 'send'].map(name => vscode.commands.registerCommand(`pipilot.browser.${name}`, () => browser.command(name))),
		vscode.commands.registerCommand('pipilot.phone', () => {
			if (root && !vscode.workspace.isTrusted) { vscode.commands.executeCommand('workbench.trust.manage'); return; }
			preview.openPhone(root).catch(error => output.appendLine(error.message));
		}),
		vscode.commands.registerCommand('pipilot.terminal', () => vscode.commands.executeCommand('workbench.action.terminal.toggleTerminal')),
		vscode.commands.registerCommand('pipilot.toggleChat', () => tab ? tab.reveal() : vscode.commands.executeCommand('workbench.action.toggleAuxiliaryBar')),
		vscode.commands.registerCommand('pipilot.stopPreviews', preview.stopAll),
		vscode.commands.registerCommand('pipilot.preview', async target => {
			if (!root) { vscode.window.showInformationMessage('Open a project folder first.'); return; }
			if (!vscode.workspace.isTrusted) { vscode.commands.executeCommand('workbench.trust.manage'); return; }
			const chosen = typeof target === 'string' && target in preview.TARGETS ? target : await preview.pick(root);
			if (chosen) await preview.open(root, chosen).catch(error => output.appendLine(error.message));
		}),
		vscode.commands.registerCommand('pipilot.addSelection', async () => {
			const text = selection();
			if (!text) return;
			await showChat();
			post({ type: 'quote', text });
		}),
		{ dispose: () => { preview.stopAll(); hold.release('project'); const child = engine; engine = undefined; child?.kill(); } },
	);
	// A project opens with the chat beside the code the first time; after that the layout is the person's.
	always.start();
	home.start().catch(error => output.appendLine(`Welcome: ${error.stack}`));
	if (root && !context.workspaceState.get('introduced')) {
		context.workspaceState.update('introduced', true);
		vscode.commands.executeCommand('pipilot.chat.focus');
	}
};
