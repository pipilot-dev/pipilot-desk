// PiPilot in the IDE: the chat view and its engine process (engine.js, built from extensions/pipilot-engine).
const vscode = require('vscode');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const Changes = require('./changes.js');
const preview = require('./preview.js');

exports.activate = context => {
	const output = vscode.window.createOutputChannel('PiPilot');
	preview.setOutput(output);
	const root = vscode.workspace.workspaceFolders?.find(folder => folder.uri.scheme === 'file')?.uri.fsPath;
	// Not for a home or root folder: recording those would read the whole disk.
	const changes = root && root !== os.homedir() && path.dirname(root) !== root ? new Changes(root, context.globalStorageUri.fsPath) : undefined;
	const inlineEdits = new Map();
	let editId = 0;
	let busy = false;
	let engine;
	let view;
	const post = message => view?.webview.postMessage(message);
	const autoApprove = () => vscode.workspace.getConfiguration('pipilot').get('autoApprove') === true;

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
			const ended = detail => { if (engine !== child) return; engine = undefined; busy = false; for (const done of inlineEdits.values()) done({ error: 'The agent stopped.' }); inlineEdits.clear(); post({ type: 'error', text: `The agent stopped (${detail}). Send a message to start it again.` }); post({ type: 'busy', busy: false }); };
			child.on('error', error => ended(error.message));
			child.on('exit', code => ended(`exit ${code}`));
			send({ type: 'autoApprove', value: autoApprove() });
		}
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
		if (message.type === 'inlineEdit') { inlineEdits.get(message.id)?.(message); inlineEdits.delete(message.id); return; }
		if (message.type === 'busy') {
			busy = message.busy;
			if (!busy) showChanges();
		}
		if (message.type === 'permission') vscode.commands.executeCommand('pipilot.chat.focus');
		post(message);
	}

	context.subscriptions.push(
		output,
		vscode.window.registerWebviewViewProvider('pipilot.chat', {
			resolveWebviewView(resolved) {
				view = resolved;
				const { webview } = resolved;
				const media = vscode.Uri.joinPath(context.extensionUri, 'media');
				const uri = name => webview.asWebviewUri(vscode.Uri.joinPath(media, name));
				const nonce = crypto.randomBytes(16).toString('base64url');
				webview.options = { enableScripts: true, localResourceRoots: [media] };
				webview.onDidReceiveMessage(async message => {
					switch (message.type) {
						case 'ready':
							post({ type: 'init', hasFolder: !!root, trusted: vscode.workspace.isTrusted, folder: root && path.basename(root), autoApprove: autoApprove() });
							send({ type: 'account' });
							break;
						case 'openFolder': vscode.commands.executeCommand('workbench.action.files.openFolder'); break;
						case 'trust': vscode.commands.executeCommand('workbench.trust.manage'); break;
						case 'preview': vscode.commands.executeCommand('pipilot.preview'); break;
						case 'openExternal': if (/^https:\/\//.test(message.url)) vscode.env.openExternal(vscode.Uri.parse(message.url)); break;
						case 'copy': vscode.env.clipboard.writeText(String(message.text)); break;
						case 'openFile': {
							const file = path.resolve(root, String(message.path));
							if (file.startsWith(root + path.sep)) vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true }).then(undefined, () => {});
							break;
						}
						case 'autoApprove': vscode.workspace.getConfiguration('pipilot').update('autoApprove', message.value === true, vscode.ConfigurationTarget.Global); break;
						case 'prompt':
							// The agent reads files from disk: unsaved edits would be lost or overwritten.
							await vscode.workspace.saveAll(false);
							if (!busy) await changes?.begin().catch(error => output.appendLine(`Changes: ${error.message}`));
							send({ type: 'prompt', text: String(message.text) });
							break;
						// One tab per file: the native workbench has no multi-file diff.
						case 'reviewAll': for (const entry of (changes?.files ?? []).slice(0, 12)) await reviewFile(entry); break;
						case 'reviewFile': await reviewFile(changes?.files?.find(({ path: file }) => file === message.path)); break;
						case 'keepChanges': await changes.keep(); showChanges(); break;
						case 'undoChanges': if (!busy) await undo(message.path); break;
						case 'account': case 'answer': case 'stop': case 'unqueue': case 'tier': case 'newChat': case 'sessions': case 'open': case 'signIn': case 'signOut': send(message); break;
					}
				});
				resolved.onDidDispose(() => { if (view === resolved) view = undefined; });
				webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'"><link rel="stylesheet" href="${uri('chat.css')}"></head><body data-logo="${uri('logo.svg')}"><div id="app"></div><script nonce="${nonce}" src="${uri('chat.js')}"></script></body></html>`;
			},
		}, { webviewOptions: { retainContextWhenHidden: true } }),
		vscode.workspace.onDidGrantWorkspaceTrust(() => { post({ type: 'trusted' }); send({ type: 'account' }); }),
		vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('pipilot.autoApprove')) { if (engine) send({ type: 'autoApprove', value: autoApprove() }); post({ type: 'autoApprove', value: autoApprove() }); } }),
		vscode.workspace.registerTextDocumentContentProvider('pipilot-before', { provideTextDocumentContent: uri => uri.query ? changes.before(uri.path.slice(1)) : '' }),
		vscode.commands.registerCommand('pipilot.edit', editSelection),
		vscode.commands.registerCommand('pipilot.newChat', () => { send({ type: 'newChat' }); post({ type: 'cleared' }); vscode.commands.executeCommand('pipilot.chat.focus'); }),
		vscode.commands.registerCommand('pipilot.history', () => send({ type: 'sessions' })),
		vscode.commands.registerCommand('pipilot.signIn', () => send({ type: 'signIn' })),
		vscode.commands.registerCommand('pipilot.signOut', () => { send({ type: 'signOut' }); post({ type: 'cleared' }); }),
		vscode.commands.registerCommand('pipilot.stopPreviews', preview.stopAll),
		vscode.commands.registerCommand('pipilot.preview', async target => {
			if (!root) { vscode.window.showInformationMessage('Open a project folder first.'); return; }
			if (!vscode.workspace.isTrusted) { vscode.commands.executeCommand('workbench.trust.manage'); return; }
			const chosen = typeof target === 'string' && target in preview.TARGETS ? target : await preview.pick(root);
			if (chosen) await preview.open(root, chosen).catch(error => output.appendLine(error.message));
		}),
		vscode.commands.registerCommand('pipilot.addSelection', async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor || editor.selection.isEmpty) return;
			await vscode.commands.executeCommand('pipilot.chat.focus');
			const { selection, document } = editor;
			post({ type: 'quote', text: `${vscode.workspace.asRelativePath(document.uri)}:${selection.start.line + 1}-${selection.end.line + 1}\n\`\`\`\n${document.getText(selection)}\n\`\`\`\n` });
		}),
		{ dispose: () => { preview.stopAll(); const child = engine; engine = undefined; child?.kill(); } },
	);
	// A project opens with the chat beside the code the first time; after that the layout is the person's.
	if (!context.workspaceState.get('introduced')) {
		context.workspaceState.update('introduced', true);
		vscode.commands.executeCommand('pipilot.chat.focus');
	}
};
