// What the agent can see and change in the IDE itself (extensions/pipilot-engine/ide-tool.mjs describes it to the model).
const vscode = require('vscode');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { commands, extensions, languages, workspace, window, Uri, Position, ConfigurationTarget } = vscode;
// The agent never loosens its own limits, whoever tells it to.
const LOCKED_SETTING = /^(pipilot\.|security\.|update\.|http\.proxy|extensions\.(stores|verifySignature|gallery|supportUntrusted))/i;
const LOCKED_COMMAND = /^(pipilot\.|workbench\.trust\.|workbench\.extensions\.|_)/;
const own = context => path.join(context.globalStorageUri.fsPath, 'made');

const best = (rows, query, words, limit = 25) => {
	const wanted = String(query ?? '').toLowerCase().split(/[\s.]+/).filter(Boolean);
	return rows.map(row => { const text = words(row).toLowerCase(); return { row, score: wanted.filter(word => text.includes(word)).length, length: text.length }; })
		.filter(({ score }) => !wanted.length || score).sort((a, b) => b.score - a.score || a.length - b.length).slice(0, limit).map(({ row }) => row);
};
const relative = (root, uri) => { const file = path.relative(root, uri.fsPath).split(path.sep).join('/'); return file.startsWith('..') ? uri.fsPath : file; };
const show = value => { const text = typeof value === 'string' ? value : JSON.stringify(value); return text === undefined ? 'nothing' : text.length > 300 ? `${text.slice(0, 300)}…` : text; };

function inProject(root, file) {
	const full = path.resolve(root, String(file ?? ''));
	if (!file || !full.startsWith(root + path.sep)) throw new Error('Give a `path` inside the project.');
	return Uri.file(full);
}
async function place(root, { path: file, line, symbol }) {
	const document = await workspace.openTextDocument(inProject(root, file));
	if (!symbol) throw new Error('Give the `symbol` to look at.');
	const on = text => { const match = new RegExp(`(?<![\\w$])${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`).exec(text); return match?.index ?? -1; };
	// The line may be a little off after an edit: take the nearest one that has the symbol.
	const lines = [...Array(document.lineCount).keys()].sort((a, b) => Math.abs(a - (line ?? 1) + 1) - Math.abs(b - (line ?? 1) + 1));
	const found = lines.find(index => on(document.lineAt(index).text) >= 0);
	if (found === undefined) throw new Error(`"${symbol}" is not in ${file}.`);
	return { document, position: new Position(found, on(document.lineAt(found).text)) };
}
async function spots(root, places) {
	const lines = [];
	for (const spot of (places ?? []).slice(0, 60)) {
		const uri = spot.uri ?? spot.targetUri, { start } = spot.range ?? spot.targetSelectionRange ?? spot.targetRange;
		const document = await workspace.openTextDocument(uri).then(value => value, () => undefined);
		lines.push(`${relative(root, uri)}:${start.line + 1}: ${document?.lineAt(start.line).text.trim().slice(0, 160) ?? ''}`);
	}
	return lines.join('\n') + (places?.length > 60 ? `\nand ${places.length - 60} more` : '') || 'None found. The language may have no extension installed for this.';
}
const titles = () => {
	const known = new Map();
	for (const extension of extensions.all) for (const { command, title, category } of [extension.packageJSON.contributes?.commands ?? []].flat()) known.set(command, { title: [category, title].map(part => typeof part === 'string' ? part : part?.value).filter(Boolean).join(': '), extension: extension.id });
	return known;
};

/** The TypeScript server starts with the first file that needs it, which can be this one. */
async function checkScript(uri) {
	for (let tries = 0; tries < 30; tries++) {
		try { return await commands.executeCommand('_typescript.checkFile', uri) ?? []; } catch { await new Promise(resolve => setTimeout(resolve, 300)); }
	}
	return [];
}

const looks = {
	async problems({ root, input }) {
		const only = input.path ? inProject(root, input.path).fsPath : undefined;
		// A language server reads a file once it is open, and answers a moment later.
		let checked = [];
		if (only) {
			const document = await workspace.openTextDocument(Uri.file(only));
			if (/^(java|type)script/.test(document.languageId)) checked = await checkScript(document.uri.toString());
			else await new Promise(resolve => { const timer = setTimeout(done, 4000); const seen = languages.onDidChangeDiagnostics(({ uris }) => { if (uris.some(uri => uri.fsPath === only)) setTimeout(done, 400); }); function done() { clearTimeout(timer); seen.dispose(); resolve(); } });
		}
		const rows = languages.getDiagnostics().filter(([uri]) => uri.scheme === 'file' && (only ? uri.fsPath === only : uri.fsPath.startsWith(root + path.sep))).flatMap(([uri, list]) => list.map(item => ({ item, line: `${['error', 'warning', 'info', 'hint'][item.severity]} ${relative(root, uri)}:${item.range.start.line + 1}: ${item.message}${item.source ? ` (${item.source})` : ''}` })));
		// The TypeScript server's own answer replaces what it may have said about an open tab before the edit.
		if (checked.length) rows.splice(0, rows.length, ...rows.filter(({ item }) => !/^(ts|js|typescript)$/.test(item.source ?? '')), ...checked.map(({ severity, message, line }) => ({ item: { severity }, line: `${['error', 'warning', 'info', 'hint'][severity]} ${input.path}:${line + 1}: ${message}` })));
		rows.sort((a, b) => a.item.severity - b.item.severity);
		return rows.slice(0, 80).map(({ line }) => line).join('\n') || `No problems reported${only ? '' : ' in the files the IDE has checked so far. Give a path to check one file'}.`;
	},
	async definition({ root, input }) { const { document, position } = await place(root, input); return spots(root, await commands.executeCommand('vscode.executeDefinitionProvider', document.uri, position)); },
	async references({ root, input }) { const { document, position } = await place(root, input); return spots(root, await commands.executeCommand('vscode.executeReferenceProvider', document.uri, position)); },
	async hover({ root, input }) {
		const { document, position } = await place(root, input);
		const found = await commands.executeCommand('vscode.executeHoverProvider', document.uri, position);
		return (found ?? []).flatMap(({ contents }) => contents).map(part => typeof part === 'string' ? part : part.value).join('\n').slice(0, 3000) || 'Nothing known about it.';
	},
	async symbols({ root, input }) {
		if (!input.path) return spots(root, (await commands.executeCommand('vscode.executeWorkspaceSymbolProvider', input.query ?? ''))?.map(({ location }) => location));
		const uri = inProject(root, input.path);
		await workspace.openTextDocument(uri);
		const list = (rows, depth) => rows.flatMap(row => [`${'  '.repeat(depth)}${vscode.SymbolKind[row.kind]} ${row.name} :${(row.selectionRange ?? row.location.range).start.line + 1}`, ...list(row.children ?? [], depth + 1)]);
		return list(await commands.executeCommand('vscode.executeDocumentSymbolProvider', uri) ?? [], 0).slice(0, 200).join('\n') || 'No outline for this file.';
	},
	extensions({ input }) {
		const installed = extensions.all.filter(({ id, packageJSON }) => !packageJSON.isBuiltin && id !== 'pipilot.pipilot');
		const row = ({ id, packageJSON }) => `${id} ${packageJSON.version}: ${packageJSON.displayName ?? packageJSON.name}. ${packageJSON.description ?? ''}`;
		return best(installed, input.query, row, 60).map(row).join('\n') || 'No extensions installed beyond the built-in ones.';
	},
	async store({ input }) {
		if (!input.query) throw new Error('Give a `query`.');
		const reply = await fetch(`https://open-vsx.org/api/-/search?size=8&query=${encodeURIComponent(input.query)}`, { signal: AbortSignal.timeout(15_000) });
		if (!reply.ok) throw new Error(`The extension store answered ${reply.status}.`);
		return (await reply.json()).extensions.map(({ namespace, name, displayName, description, downloadCount, verified }) => `${namespace}.${name}: ${displayName ?? name}. ${description ?? ''} (${downloadCount} downloads${verified ? ', verified publisher' : ''}${extensions.getExtension(`${namespace}.${name}`) ? ', installed' : ''})`).join('\n') || 'Nothing found.';
	},
	async commands({ input }) {
		const known = titles();
		const row = id => `${id}${known.has(id) ? `: ${known.get(id).title} (${known.get(id).extension})` : ''}`;
		return best((await commands.getCommands(true)).filter(id => !LOCKED_COMMAND.test(id)), input.query, row).map(row).join('\n') || 'No such command.';
	},
	settings({ input }) {
		const about = new Map(extensions.all.flatMap(({ packageJSON }) => [packageJSON.contributes?.configuration ?? []].flat()).flatMap(({ properties }) => Object.entries(properties ?? {})));
		const keys = [];
		const all = workspace.getConfiguration();
		const walk = (value, prefix) => { for (const [name, inner] of Object.entries(value ?? {})) { const key = prefix + name; if (typeof inner === 'function') continue; if (all.inspect(key)?.defaultValue !== undefined || about.has(key)) keys.push(key); else if (inner && typeof inner === 'object' && !Array.isArray(inner)) walk(inner, `${key}.`); } };
		walk(all, '');
		const row = key => { const { type, enum: choices, description, markdownDescription } = about.get(key) ?? {}; return `${key} = ${show(all.get(key))}${choices ? ` (${choices.map(show).join(' | ')})` : type ? ` (${type})` : ''}${description ?? markdownDescription ? `: ${String(description ?? markdownDescription).slice(0, 160)}` : ''}`; };
		return best([...new Set([...keys, ...about.keys()])], input.query, key => `${key} ${key.replace(/([A-Z])/g, ' $1')} ${about.get(key)?.description ?? ''}`).map(row).join('\n') || 'No such setting.';
	},
	themes() {
		const list = kind => extensions.all.flatMap(({ packageJSON }) => packageJSON.contributes?.[kind] ?? []).map(({ id, label }) => id ?? label).join(', ');
		return `Now: ${workspace.getConfiguration('workbench').get('colorTheme')}\nColour themes: ${list('themes')}\nFile icon themes: ${list('iconThemes')}`;
	},
};

/** Adds a rule at the end of keybindings.json, where the last match wins, keeping the person's comments. */
async function addShortcut(context, rule) {
	const file = path.join(context.globalStorageUri.fsPath, '../../keybindings.json');
	const before = await fs.promises.readFile(file, 'utf8').catch(() => '[]');
	const end = before.lastIndexOf(']');
	const head = end < 0 ? '[' : before.slice(0, end).trimEnd();
	// Comments aside, is there a rule before this one that still needs its comma?
	const bare = head.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, part => part[0] === '"' ? '""' : '').trimEnd();
	await fs.promises.mkdir(path.dirname(file), { recursive: true });
	await fs.promises.writeFile(file, `${head}${/[[,]$/.test(bare) ? '' : '\n\t,'}\n\t${JSON.stringify(rule)}\n]\n`);
}

/** A .vsix is a zip; these files are small, so they are stored as they are. */
function zip(files) {
	const parts = [], index = [];
	let at = 0;
	for (const [name, content] of Object.entries(files)) {
		const data = Buffer.from(content), title = Buffer.from(name), fields = Buffer.alloc(26);
		fields.writeUInt16LE(20, 0); fields.writeUInt16LE(0x800, 2); fields.writeUInt16LE(0x21, 8); fields.writeUInt32LE(zlib.crc32(data), 10); fields.writeUInt32LE(data.length, 14); fields.writeUInt32LE(data.length, 18); fields.writeUInt16LE(title.length, 22);
		const offset = Buffer.alloc(14); offset.writeUInt32LE(at, 10);
		index.push(Buffer.from('504b01021400', 'hex'), fields, offset, title);
		parts.push(Buffer.from('504b0304', 'hex'), fields, title, data);
		at += 30 + title.length + data.length;
	}
	const list = Buffer.concat(index), tail = Buffer.alloc(22), count = Object.keys(files).length;
	tail.writeUInt32LE(0x06054b50, 0); tail.writeUInt16LE(count, 8); tail.writeUInt16LE(count, 10); tail.writeUInt32LE(list.length, 12); tail.writeUInt32LE(at, 16);
	return Buffer.concat([...parts, list, tail]);
}
const xml = text => String(text).replace(/[<>&"]/g, c => `&#${c.charCodeAt(0)};`);

async function makeExtension(context, { id, name: called, contributes = {}, code }) {
	const name = String(id ?? '').replace(/^made\./, '');
	if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(name)) throw new Error('`id` must be a short name such as word-count: small letters, digits and hyphens.');
	if (!code?.trim()) throw new Error('Give the `code` of extension.js.');
	try { new Function('require', 'module', 'exports', code); } catch (error) { throw new Error(`The code does not parse: ${error.message}`); }
	const full = `made.${name}`;
	const [major = 0, minor = 0] = String(extensions.getExtension(full)?.packageJSON.version ?? '0.0').split('.').map(Number);
	const manifest = { name, displayName: called ?? name, description: 'Made by PiPilot for you.', version: `${major}.${minor + 1}.0`, publisher: 'made', engines: { vscode: '^1.90.0' }, main: './extension.js', activationEvents: ['onStartupFinished'], contributes };
	const folder = path.join(own(context), name);
	await fs.promises.mkdir(folder, { recursive: true });
	await fs.promises.writeFile(path.join(folder, 'package.json'), JSON.stringify(manifest, null, 2));
	await fs.promises.writeFile(path.join(folder, 'extension.js'), code);
	const file = path.join(folder, `${name}.vsix`);
	await fs.promises.writeFile(file, zip({
		'extension.vsixmanifest': `<?xml version="1.0" encoding="utf-8"?><PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011"><Metadata><Identity Language="en-US" Id="${name}" Version="${manifest.version}" Publisher="made"/><DisplayName>${xml(manifest.displayName)}</DisplayName><Description>${manifest.description}</Description></Metadata><Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>`,
		'[Content_Types].xml': '<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>',
		'extension/package.json': JSON.stringify(manifest, null, 2), 'extension/extension.js': code,
	}));
	await commands.executeCommand('workbench.extensions.installExtension', Uri.file(file));
	const running = await until(() => extensions.getExtension(full)?.packageJSON.version === manifest.version);
	if (!running) return `Installed ${full} ${manifest.version}. It takes effect when the window is reloaded (command workbench.action.reloadWindow).`;
	try { await extensions.getExtension(full).activate(); } catch (error) { return `Installed ${full}, but it failed to start: ${error.message}. Fix the code and install it again.`; }
	return `Installed and running: ${full} ${manifest.version}. Its source is in ${folder.replace(os.homedir(), '~')}.`;
}
async function until(check) { for (let tries = 0; tries < 40; tries++) { if (check()) return true; await new Promise(resolve => setTimeout(resolve, 150)); } return false; }

const changes = {
	async command({ input }) {
		if (!input.id || LOCKED_COMMAND.test(input.id)) throw new Error('That command is not available to the agent.');
		const result = await commands.executeCommand(input.id, ...input.args ?? []);
		await workspace.saveAll(false);
		return `Ran ${input.id}.${result === undefined ? '' : ` It returned ${show(result)}`}`;
	},
	async install({ input }) {
		if (!/^[\w-]+\.[\w.-]+$/.test(input.id ?? '')) throw new Error('Give the extension `id` as publisher.name.');
		await commands.executeCommand('workbench.extensions.installExtension', input.id);
		return await until(() => extensions.getExtension(input.id)) ? `${input.id} is installed and ready.` : `${input.id} is installed. It may need the window reloaded (command workbench.action.reloadWindow).`;
	},
	async uninstall({ input }) { await commands.executeCommand('workbench.extensions.uninstallExtension', input.id); return `Uninstalled ${input.id}.`; },
	async setting({ input }) {
		if (!input.key || LOCKED_SETTING.test(input.key)) throw new Error('The person has to change that setting themselves: it guards what the agent and extensions may do.');
		const settings = workspace.getConfiguration();
		const before = settings.get(input.key);
		await settings.update(input.key, input.value ?? undefined, input.scope === 'project' ? ConfigurationTarget.Workspace : ConfigurationTarget.Global);
		return `${input.key}: ${show(before)} -> ${show(workspace.getConfiguration().get(input.key))}`;
	},
	async shortcut({ context, input }) {
		if (!input.key || !input.id) throw new Error('Give the `key` and the command `id`.');
		if (!(await commands.getCommands(true)).includes(input.id)) throw new Error(`There is no command ${input.id}. Find it with look "commands".`);
		await addShortcut(context, { key: input.key.toLowerCase(), command: input.id, ...input.when && { when: input.when }, ...input.args?.length && { args: input.args[0] } });
		return `${input.key} now runs ${input.id}.`;
	},
	async rename({ root, input }) {
		const { document, position } = await place(root, input);
		if (!input.value) throw new Error('Give the new name as `value`.');
		const edit = await commands.executeCommand('vscode.executeDocumentRenameProvider', document.uri, position, String(input.value));
		if (!edit?.size) throw new Error('Nothing can rename that. Edit the files instead.');
		await workspace.applyEdit(edit);
		await workspace.saveAll(false);
		return `Renamed in ${edit.entries().map(([uri, list]) => `${relative(root, uri)} (${list.length})`).join(', ')}.`;
	},
	async format({ root, input }) {
		const uri = inProject(root, input.path);
		const document = await workspace.openTextDocument(uri);
		const { tabSize = 4, insertSpaces = true } = workspace.getConfiguration('editor', document);
		const edits = await commands.executeCommand('vscode.executeFormatDocumentProvider', uri, { tabSize, insertSpaces });
		if (!edits?.length) return 'Already formatted, or no formatter is installed for this language.';
		const edit = new vscode.WorkspaceEdit();
		edit.set(uri, edits);
		await workspace.applyEdit(edit);
		await document.save();
		return `Formatted ${input.path}.`;
	},
	extension: ({ context, input }) => makeExtension(context, input),
};

/** Does one `look` or `change` of the agent; always resolves to { text, isError }. */
module.exports = async function ide(context, root, kind, input) {
	const actions = kind === 'change' ? changes : looks;
	try {
		if (!Object.hasOwn(actions, input.action)) throw new Error(`There is no action "${input.action}".`);
		const work = Promise.resolve(actions[input.action]({ context, root, input }));
		let timer;
		const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The IDE took too long. It may be waiting for the person.')), 90_000); });
		return { text: String(await Promise.race([work, late]).finally(() => clearTimeout(timer))), isError: false };
	} catch (error) { return { text: error?.message ?? String(error), isError: true }; }
};
