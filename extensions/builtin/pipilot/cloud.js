// Cloud agents: a chat and its project move to a sandbox, the agent goes on there with this computer off, and the changes
// come back. The agent process signs the calls (engine.js), so the person's sign-in never reaches this file.
const vscode = require('vscode');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { applyResult, hiddenSecrets, looksSecret, packProject, sha256, temporary } = require('./bundle.js');

/** What an agent in a sandbox may say to the chat. */
const HEARD = new Set(['user', 'text', 'tool', 'toolResult', 'permission', 'question', 'answered', 'error', 'notice', 'busy', 'queued', 'unqueued', 'delivered', 'returned']);
const OVER = new Set(['finished', 'failed', 'stopped']);
const LABEL = { uploading: 'Uploading', starting: 'Starting', working: 'Working', waiting: 'Waiting for you', idle: 'Done', finished: 'Done', failed: 'Ended early', stopped: 'Stopped' };
const ICON = { uploading: 'cloud-upload', starting: 'loading~spin', working: 'loading~spin', waiting: 'question', idle: 'pass', finished: 'pass', failed: 'warning', stopped: 'circle-slash' };
/** How long the cloud may take. It wakes a sandbox for some of these, and packs the work for one. */
const SECONDS = { create: 150, start: 90, events: 60, send: 90, finish: 200, result: 90 };
const CHUNK = 1024 * 1024;
const PLAN = 'Cloud agents are part of the Pilot plan and above.';
const FAILED = { signed_out: 'Sign in to PiPilot first.', unavailable: 'The PiPilot cloud cannot be reached right now. Your work there is safe. Try again in a moment.' };

/** What a message of the agent says about the run. The cloud's own word for it comes later. */
const statusAfter = message => message.type === 'busy' ? message.busy ? 'working' : 'idle' : { question: 'waiting', permission: 'waiting', answered: 'working' }[message.type];

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const files = count => `${count} ${count === 1 ? 'file' : 'files'}`;
const size = bytes => bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(1)} MB`;
const minutes = count => [count >= 60 ? `${Math.floor(count / 60)} h` : '', count % 60 || !count ? `${count % 60} min` : ''].filter(Boolean).join(' ');
/** Files go only to and from an encrypted address, or this computer in a test. */
const checked = address => { const url = new URL(address); if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) throw new Error('The cloud gave an address that is not safe to use.'); return url; };

module.exports = class Cloud {
	/** `ide`: { context, root, changes, chat, output, engine(message), showChat(), openChat(id), showChanges(), chatVisible() } */
	constructor(ide) {
		Object.assign(this, ide);
		this.calls = new Map();
		this.nextCall = 0;
		this.runs = [];
		this.limits = undefined;
		/** The run of this folder: { runId, name, sessionId, status, minutes, story, ... }. */
		this.run = Object.values(this.known()).find(run => run.root === this.root);
		/** Whether the chat shows it, rather than the agent on this computer. */
		this.attached = false;
		this.seen = 0;
		this.changed = new vscode.EventEmitter();
		this.tree = vscode.window.createTreeView('pipilot.cloudRuns', { treeDataProvider: { onDidChangeTreeData: this.changed.event, getChildren: run => run ? run.of ? [] : [{ of: run }] : this.runs, getTreeItem: run => run.of ? this.about(run.of) : this.item(run) } });
		this.tree.onDidChangeVisibility(({ visible }) => { if (visible) this.refresh(); });
		this.say('unknown');
	}

	known() { return this.context.globalState.get('cloudRuns', {}); }
	async remember(run) { await this.context.globalState.update('cloudRuns', { ...this.known(), [run.runId]: { runId: run.runId, name: run.name, root: this.root, sessionId: run.sessionId, title: run.title } }); }
	async forget(runId) {
		const { [runId]: gone, ...rest } = this.known();
		await this.context.globalState.update('cloudRuns', rest);
		await fs.promises.rm(this.storyFile(runId), { force: true });
		if (gone?.root === this.root) await this.changes?.forget(runId);
		if (this.run?.runId === runId) { this.run = undefined; this.attached = false; this.follow = undefined; }
		this.show();
	}
	storyFile(runId) { return path.join(this.context.globalStorageUri.fsPath, 'cloud', `${runId.replace(/[^\w-]/g, '')}.json`); }

	// ---- The API -----------------------------------------------------------------------------------------------------

	call(act, body = {}) {
		return new Promise((resolve, reject) => {
			const id = ++this.nextCall;
			this.calls.set(id, ({ status, data }) => {
				if (status >= 200 && status < 300 && data) resolve(data);
				else reject(Object.assign(new Error(FAILED[data?.code] ?? (typeof data?.error === 'string' && status >= 400 && data.code ? data.error : FAILED.unavailable)), { status, code: data?.code }));
			});
			this.engine({ type: 'cloud', id, seconds: SECONDS[act], body: { act, ...body } });
		});
	}
	/** Messages of the agent process that are for this file. */
	receive(message) {
		if (message.type === 'cloud') { this.calls.get(message.id)?.(message); this.calls.delete(message.id); return true; }
		if (message.type === 'handedOver') { this.handedOver?.(message); return true; }
		return false;
	}
	/** The agent process ended: nothing it was asked will be answered. */
	engineEnded() {
		for (const done of this.calls.values()) done({ status: 0, data: { code: 'unavailable' } });
		this.calls.clear();
		this.handedOver?.(undefined);
	}

	/** Called when the account is known. */
	async signedIn(signedIn) {
		if (!signedIn) { this.limits = undefined; this.runs = []; this.say('signedOut'); this.show(); return; }
		await this.refresh();
		if (this.run) this.watch();
	}

	async refresh() {
		clearTimeout(this.again);
		try {
			this.limits = await this.call('limits');
			this.runs = this.limits.allowed || this.run ? (await this.call('list')).runs : [];
			this.say(this.limits.allowed ? 'ready' : 'plan');
			const mine = this.runs.find(run => run.runId === this.run?.runId);
			if (mine && !this.attached) this.update(mine);
		} catch (error) {
			this.output.appendLine(`Cloud: ${error.message} (${error.status ?? ''})`);
			this.limits = undefined;
			this.say(error.code === 'signed_out' ? 'signedOut' : 'unavailable');
		}
		this.changed.fire();
		this.show();
		// While the list is on the screen, or a run of this folder goes on behind another chat.
		if (this.tree.visible || (this.run && !this.attached && !OVER.has(this.run.status))) this.again = setTimeout(() => this.refresh(), 30_000);
	}
	say(state) { vscode.commands.executeCommand('setContext', 'pipilot.cloud', state); }

	/** The runs whose changes are back in their folder. The cloud keeps a copy of them for a week. */
	back() { return this.context.globalState.get('cloudBack', []); }
	statusOf(run) { return run.runId === this.run?.runId ? this.run.status : run.status; }
	/** The line under a run. */
	about(run) {
		const status = this.statusOf(run);
		const item = new vscode.TreeItem([this.back().includes(run.runId) ? 'Brought back' : LABEL[status] ?? status, run.minutes ? minutes(run.minutes) : ''].filter(Boolean).join(' · '));
		item.id = `${run.runId}-about`;
		item.command = { command: 'pipilot.cloud.open', title: 'Open', arguments: [run] };
		return item;
	}
	item(run) {
		const here = this.known()[run.runId];
		const status = this.statusOf(run);
		const item = new vscode.TreeItem(run.name || 'Untitled', vscode.TreeItemCollapsibleState.Expanded);
		item.id = run.runId;
		item.iconPath = new vscode.ThemeIcon(ICON[status] ?? 'cloud', status === 'waiting' ? new vscode.ThemeColor('charts.orange') : ['idle', 'finished'].includes(status) ? new vscode.ThemeColor('charts.green') : undefined);
		item.tooltip = [run.name, status === 'waiting' ? run.waitingFor : run.error, here ? here.root : 'Started on another computer', `Started ${new Date(run.createdAt).toLocaleString()}`].filter(Boolean).join('\n');
		item.contextValue = `${here?.root === this.root ? 'here' : 'elsewhere'}-${OVER.has(status) ? 'over' : 'going'}`;
		item.command = { command: 'pipilot.cloud.open', title: 'Open', arguments: [run] };
		return item;
	}

	/** Tells the chat about this folder's run. */
	show() {
		const { run } = this;
		this.chat.post({ type: 'cloud', allowed: this.limits?.allowed === true && !!this.changes, run: run && { status: run.status ?? 'starting', name: run.name, minutes: run.minutes ?? 0, waitingFor: run.waitingFor, error: run.error, shown: this.attached, busy: run.busyWith } });
		const waiting = this.runs.filter(({ status }) => status === 'waiting').length;
		this.tree.badge = waiting ? { value: waiting, tooltip: `${waiting} waiting for you` } : undefined;
	}
	update(news) {
		const before = this.run.status;
		Object.assign(this.run, { status: news.status, minutes: news.minutes ?? this.run.minutes, waitingFor: news.waitingFor, error: news.error });
		if (before === news.status || !before) return;
		this.changed.fire();
		const text = { waiting: `PiPilot has a question in the cloud${news.waitingFor ? `: ${news.waitingFor}` : '.'}`, idle: 'PiPilot is done in the cloud.', finished: 'PiPilot is done in the cloud.', failed: 'The work in the cloud ended early. What was done until then can still be brought back.' }[news.status];
		if (text && !(this.attached && this.chatVisible()) && !this.run.busyWith) vscode.window.showInformationMessage(text, 'Open').then(choice => { if (choice) this.open(this.run); });
	}

	// ---- There -------------------------------------------------------------------------------------------------------

	/** Moves the chat and the project. `prompt`: what to do there; without one the agent carries on. */
	async start({ text = '', images = [], mode = 'agent' } = {}) {
		if (this.starting) return;
		if (!this.limits?.allowed) { vscode.window.showInformationMessage(this.limits ? PLAN : FAILED.unavailable); return; }
		if (this.run) { await this.open(this.run); vscode.window.showInformationMessage('This folder already has work in the cloud. Bring it back first.'); return; }
		const { activeRuns, maxActiveRuns, minutesUsed, minutesLimit, maxUploadBytes, maxRunMinutes } = this.limits;
		if (maxActiveRuns >= 0 && activeRuns >= maxActiveRuns) { vscode.window.showInformationMessage(`Your plan runs ${maxActiveRuns} in the cloud at a time. Bring one back first.`); return; }
		if (minutesLimit >= 0 && minutesUsed >= minutesLimit) { vscode.window.showInformationMessage("You've used this month's cloud minutes."); return; }
		if (!text.trim() && !images.length && !this.chat.busy) { vscode.window.showInformationMessage('Write what PiPilot should do in the cloud, then choose this again.'); return; }
		this.starting = true;
		const runKey = crypto.randomUUID();
		let folder;
		let runId;
		let handed;
		try {
			await vscode.workspace.saveAll(false);
			const first = await this.changes.snapshot(runKey);
			const secrets = [...new Set([...first.files.filter(file => looksSecret(file.path)).map(file => file.path), ...await hiddenSecrets(this.root)])];
			const total = first.files.reduce((sum, file) => sum + file.size, 0);
			const left = minutesLimit >= 0 ? ` You have ${minutes(minutesLimit - minutesUsed)} of cloud time left this month.` : '';
			const go = 'Continue in the Cloud';
			const yes = await vscode.window.showInformationMessage('Continue in the cloud?', { modal: true, detail: `${files(first.files.length)} (${size(total)}) and this chat are copied to a private cloud computer. PiPilot works there without stopping to ask, also when this computer is off.${maxRunMinutes >= 0 ? ` It can work for up to ${minutes(maxRunMinutes)}.` : ''}${left}\n\nNothing changes in this folder until you bring the work back.` }, go);
			if (yes !== go) return;
			let take = [];
			if (secrets.length) {
				const picked = await vscode.window.showQuickPick(secrets.map(label => ({ label })), { canPickMany: true, ignoreFocusOut: true, title: 'These files may hold secrets', placeHolder: 'Tick the ones the cloud needs. The rest stay here.' });
				if (!picked) return;
				take = picked.map(({ label }) => label);
			}
			await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Moving to the cloud', cancellable: true }, async (progress, cancel) => {
				const cancelled = () => cancel.isCancellationRequested;
				const stop = () => { if (cancelled()) throw Object.assign(new Error('Cancelled'), { cancelled: true }); };
				progress.report({ message: 'Packing the project' });
				handed = await new Promise(resolve => { this.handedOver = resolve; this.engine({ type: 'handOver', id: runKey }); });
				if (!handed) throw new Error('The agent stopped. Try again.');
				// The agent may have changed files until just now.
				await vscode.workspace.saveAll(false);
				const { tree, files: project } = await this.changes.snapshot(runKey);
				folder = await temporary();
				const session = await fs.promises.readFile(this.sessionFile(handed.sessionId)).then(data => ({ id: handed.sessionId, data }), () => undefined);
				const name = (this.chat.state.title?.title || this.chat.story.find(event => event.type === 'user')?.text || text || path.basename(this.root)).split('\n')[0].slice(0, 80);
				const packed = await packProject({ root: this.root, folder, files: project, take, session, cancelled, run: { name, baseId: tree, sessionId: handed.sessionId, turnId: handed.turnId, tier: handed.tier, mode } });
				stop();
				if (maxUploadBytes >= 0 && packed.bytes > maxUploadBytes) throw new Error(`The project is ${size(packed.bytes)} packed, and the cloud takes ${size(maxUploadBytes)}. Add large files it does not need to .gitignore.`);
				progress.report({ message: `Uploading ${size(packed.bytes)}` });
				const made = await this.call('create', { name, baseId: tree, uploadBytes: packed.bytes, sha256: packed.sha256, clientId: runKey });
				runId = made.runId;
				await this.upload(made, packed, stop, done => progress.report({ message: `Uploading ${size(packed.bytes)}, ${Math.floor(done * 100)}%` }));
				stop();
				progress.report({ message: 'Starting' });
				const prompt = text.trim() || images.length ? { text: text.trim() || 'Look at this image.', images, mode } : undefined;
				// Work under way goes on there first; what waited here waits there, in its order.
				const queued = [...handed.queued, ...(handed.working && prompt ? [prompt] : [])];
				const { status } = await this.call('start', { runId, tier: handed.tier, prompt: handed.working ? undefined : prompt, mode, autoApprove: true });
				await this.changes.rename(runKey, runId);
				const run = { runId, name, title: this.chat.state.title?.title, root: this.root, sessionId: handed.sessionId, status, minutes: 0 };
				await fs.promises.mkdir(path.dirname(this.storyFile(runId)), { recursive: true });
				await fs.promises.writeFile(this.storyFile(runId), JSON.stringify(this.chat.story), { mode: 0o600 });
				await this.remember(run);
				this.run = run;
				await this.attach();
				for (const message of queued) await this.send({ type: 'prompt', ...message });
				// It is on its way: the message box is free for the next one.
				this.chat.draft = { ...this.chat.draft, text: '' };
				this.chat.post({ type: 'taken' });
				if (packed.leftOut.length) this.chat.post({ type: 'notice', text: `Stayed on this computer: ${packed.leftOut.slice(0, 6).join(', ')}${packed.leftOut.length > 6 ? ` and ${packed.leftOut.length - 6} more` : ''}` });
			});
			this.refresh();
		} catch (error) {
			if (runId) await this.call('delete', { runId }).catch(() => {});
			if (!error.cancelled) vscode.window.showErrorMessage(`This was not moved to the cloud. ${error.message}`);
			if (handed?.queued.length && !this.run) this.chat.post({ type: 'returned', texts: handed.queued.map(message => message.text), all: true });
			if (handed?.working && !this.run) this.chat.post({ type: 'notice', text: 'PiPilot stopped here. Send a message to go on.' });
		} finally {
			this.starting = false;
			this.handedOver = undefined;
			if (!this.run) await this.changes.forget(runKey);
			if (folder) await fs.promises.rm(folder, { recursive: true, force: true });
		}
	}

	/** In pieces, straight into the run's sandbox. After a break it goes on from what arrived. */
	async upload({ uploadUrl, uploadHeaders: headers }, { archive, bytes }, stop, report) {
		checked(uploadUrl);
		const ask = async (address, method, body) => {
			const response = await fetch(address, { method, headers, body, redirect: 'error', signal: AbortSignal.timeout(method === 'POST' ? 180_000 : 90_000) });
			return { ok: response.ok, status: response.status, ...await response.json().catch(() => ({})) };
		};
		const file = await fs.promises.open(archive, 'r');
		try {
			let at = 0;
			let failed = 0;
			while (at < bytes) {
				stop();
				const piece = Buffer.alloc(Math.min(CHUNK, bytes - at));
				await file.read(piece, 0, piece.length, at);
				let answer = await ask(`${uploadUrl}?offset=${at}`, 'PUT', piece).catch(() => undefined);
				if (answer?.ok) { failed = 0; at = answer.bytes ?? at + piece.length; report(at / bytes); continue; }
				if (++failed > 6 || [401, 413].includes(answer?.status)) throw new Error('The upload did not get through. Check the connection and try again.');
				await wait(250 * 2 ** failed);
				answer = await ask(uploadUrl, 'GET').catch(() => undefined);
				if (answer?.ok) at = answer.bytes;
			}
		} finally { await file.close(); }
		for (let tries = 0; ; tries++) {
			stop();
			// Asking twice does no harm: it answers the same.
			const answer = await ask(`${uploadUrl}/done`, 'POST').catch(() => undefined);
			if (answer?.ok) return;
			if (answer?.status === 400 || tries === 4) throw new Error(answer?.error ?? 'The upload did not get through. Try again.');
			await wait(1000 * 2 ** tries);
		}
	}

	/** Shows the run in the chat: what was said here before, then everything it did since. */
	async attach() {
		const { run } = this;
		if (!run) return;
		const story = await fs.promises.readFile(this.storyFile(run.runId), 'utf8').then(JSON.parse).catch(() => []);
		this.seen = 0;
		this.attached = true;
		this.chat.reset(story, run.title ?? run.name);
		this.chat.post({ type: 'notice', text: 'Continued in the cloud' });
		this.show();
		this.watch();
	}
	/** The chat turns to something else; the run goes on. */
	detach() {
		if (!this.attached) return;
		this.attached = false;
		this.follow = undefined;
		this.show();
		this.refresh();
	}

	async watch() {
		const { run } = this;
		if (!run || !this.attached) return;
		const me = this.follow = {};
		let pause = 1000;
		while (this.follow === me) {
			try {
				const { events, status, more } = await this.call('events', { runId: run.runId, after: this.seen, wait: 20 });
				if (this.follow !== me) return;
				let now;
				for (const { seq, at, message } of events) {
					if (!(seq > this.seen)) continue;
					this.seen = seq;
					if (!HEARD.has(message?.type)) continue;
					this.chat.post({ ...message, at: Date.parse(at) || Date.now() });
					const next = statusAfter(message);
					if (next) now = { status: next, waitingFor: next === 'waiting' ? message.title ?? message.tool : undefined };
				}
				if (!more) {
					if (OVER.has(status) && this.chat.busy) this.chat.post({ type: 'busy', busy: false });
					// Beside new messages the cloud's status can be older than they are. Without any it is the latest word.
					if (OVER.has(status) || !events.length) this.update((await this.call('get', { runId: run.runId })).run);
					else if (now) this.update(now);
					this.show();
					if (OVER.has(status)) return;
				}
				pause = 1000;
			} catch (error) {
				if (this.follow !== me) return;
				if (error.status === 404) { this.gone(); return; }
				if (error.code === 'signed_out') return;
				await wait(pause);
				pause = Math.min(pause * 2, 30_000);
			}
		}
	}
	async gone() {
		const { runId } = this.run;
		if (this.chat.busy) this.chat.post({ type: 'busy', busy: false });
		this.chat.post({ type: 'notice', text: 'This run is no longer in the cloud. Runs are kept for 7 days.' });
		await this.forget(runId);
		this.refresh();
	}

	/** A message of the chat that is for the agent there. */
	async send(message) {
		const { run } = this;
		if (OVER.has(run.status)) { this.chat.post({ type: 'notice', text: 'This run is over. Bring the changes back to go on here.' }); if (message.type === 'prompt') this.chat.post({ type: 'quote', text: message.text }); return; }
		const id = crypto.randomUUID();
		// The agent knows a prompt by it, too: one that a crash makes the cloud send twice runs once.
		if (message.type === 'prompt') message = { ...message, id };
		for (let tries = 0; ; tries++) {
			// The same id again does nothing there, so a lost answer costs no second prompt.
			try { await this.call('send', { runId: run.runId, id, message }); return; } catch (error) {
				if (!error.status && tries < 3) { await wait(1000 * 2 ** tries); continue; }
				if (message.type === 'prompt') this.chat.post({ type: 'quote', text: message.text });
				this.chat.post({ type: 'notice', text: `Not sent. ${error.message}` });
				return;
			}
		}
	}

	// ---- And back ----------------------------------------------------------------------------------------------------

	async open(entry) {
		if (this.back().includes(entry?.runId)) { vscode.window.showInformationMessage('This work is already back. Its chat is in the chat history of its folder.'); return; }
		const here = this.known()[entry?.runId];
		if (!here) { vscode.window.showInformationMessage('This was started on another computer. Bring it back there.'); return; }
		if (here.root !== this.root) {
			if (await vscode.window.showInformationMessage(`This belongs to ${path.basename(here.root)}.`, 'Open Folder')) vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(here.root));
			return;
		}
		if (!this.attached) {
			if (this.chat.busy) { vscode.window.showInformationMessage('PiPilot is working in the chat here. Open the cloud run when it is done.'); return; }
			await this.attach();
		}
		await this.showChat();
	}

	async bringBack() {
		const { run } = this;
		if (!run || run.busyWith) return;
		if (['starting', 'working', 'waiting'].includes(run.status)) {
			const go = 'Stop and Bring Back';
			if (await vscode.window.showWarningMessage('PiPilot is still working in the cloud.', { modal: true, detail: 'Bringing the work back now stops it there. You get everything it has done so far.' }, go) !== go) return;
		}
		let folder;
		run.busyWith = 'Bringing it back';
		this.show();
		try {
			await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Bringing the work back' }, async progress => {
				await this.finish(run);
				progress.report({ message: 'Downloading' });
				const archive = await this.download(run);
				await vscode.workspace.saveAll(false);
				await this.changes.begin();
				folder = await temporary();
				const { report, files: came } = await applyResult({ root: this.root, archive, folder, recorded: file => this.changes.recorded(run.runId, file) });
				const session = came.get(`session/${run.sessionId}.json`);
				if (session) await this.keepSession(run.sessionId, session.data);
				await this.context.globalState.update('cloudBack', [...this.back(), run.runId].slice(-100));
				await this.forget(run.runId);
				await this.openChat(session ? run.sessionId : undefined);
				await this.showChanges();
				this.tell(report);
			});
		} catch (error) {
			vscode.window.showErrorMessage(`The work was not brought back. ${error.message}`);
		} finally {
			run.busyWith = undefined;
			if (folder) await fs.promises.rm(folder, { recursive: true, force: true });
			this.show();
			this.refresh();
		}
	}
	/** Ends the run and has its work packed, which can take longer than a connection lasts. */
	async finish(run) {
		const status = () => this.call('get', { runId: run.runId }).then(answer => answer.run.status, () => undefined);
		for (let tries = 1; ; tries++) {
			try {
				if ((await this.call('finish', { runId: run.runId })).status === 'finished') return;
				throw Object.assign(new Error(run.error ? `The cloud has no result: ${run.error}` : 'The cloud has no result of this run.'), { status: 409 });
			} catch (error) {
				if ((error.status && error.status < 500) || tries === 4) throw error;
				for (let i = 0, now = await status(); i < 15 && now !== 'failed'; i++, now = await status()) { if (now === 'finished') return; await wait(2000); }
			}
		}
	}
	async download(run) {
		for (let tries = 1; ; tries++) {
			// Each time anew: it also wakes the sandbox that holds the result.
			const { resultUrl, sha256: expected } = await this.call('result', { runId: run.runId });
			const address = checked(resultUrl);
			try {
				const response = await fetch(address, { redirect: 'error', signal: AbortSignal.timeout(900_000) });
				if (!response.ok) throw new Error(`The download failed (${response.status}). Try again.`);
				const archive = Buffer.from(await response.arrayBuffer());
				if (sha256(archive) !== expected) throw new Error('The download arrived damaged. Try again.');
				return archive;
			} catch (error) { if (tries === 3) throw error; await wait(1000 * tries); }
		}
	}
	sessionFile(id) { return path.join(os.homedir(), '.pipilot', 'sessions', `${id.replace(/[^\w-]/g, '')}.json`); }
	/** The chat as it is now takes the place of the one that left. It belongs to this folder again. */
	async keepSession(id, data) {
		const row = JSON.parse(data.toString());
		if (!Array.isArray(row?.transcript)) return;
		const file = this.sessionFile(id);
		await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
		await fs.promises.writeFile(file, JSON.stringify({ ...row, sessionId: id, cwd: this.root }), { mode: 0o600 });
	}
	tell({ changed, merged, conflicts, kept, beside, refused }) {
		const all = changed.length + merged.length + conflicts.length + beside.length;
		const lines = [all ? `Brought back ${files(all)}. Look ${all === 1 ? 'it' : 'them'} over below.` : 'The work is back. No files changed.'];
		if (merged.length) lines.push(`Merged with your own changes: ${merged.join(', ')}`);
		if (conflicts.length) lines.push(`You both changed the same lines in ${conflicts.join(', ')}. Both versions are marked in the file: choose there.`);
		if (beside.length) lines.push(`You changed these too, so the cloud's version is beside yours: ${beside.join(', ')}`);
		if (kept.length) lines.push(`Deleted in the cloud but changed by you, so they stay: ${kept.join(', ')}`);
		if (refused.length) lines.push(`Not brought back, because of where they would go: ${refused.join(', ')}`);
		for (const text of lines) this.chat.post({ type: 'notice', text });
		if (conflicts[0]) vscode.window.showTextDocument(vscode.Uri.file(path.join(this.root, conflicts[0])), { preview: false }).then(undefined, () => {});
	}

	async remove(entry) {
		const runId = entry?.runId ?? this.run?.runId;
		if (!runId) return;
		const name = this.runs.find(run => run.runId === runId)?.name ?? this.run?.name;
		const go = 'Delete';
		if (await vscode.window.showWarningMessage(`Delete “${name}” from the cloud?`, { modal: true, detail: 'It stops there, and changes you have not brought back are lost.' }, go) !== go) return;
		try { await this.call('delete', { runId }); } catch (error) { if (error.status !== 404) { vscode.window.showErrorMessage(`Not deleted. ${error.message}`); return; } }
		const shown = this.attached && this.run?.runId === runId;
		const session = this.run?.sessionId;
		await this.forget(runId);
		// Back to the chat as it was before it left, if there was one.
		if (shown) await this.openChat(fs.existsSync(this.sessionFile(session)) ? session : undefined);
		this.refresh();
	}

	dispose() { clearTimeout(this.again); this.follow = undefined; this.tree.dispose(); }
};
