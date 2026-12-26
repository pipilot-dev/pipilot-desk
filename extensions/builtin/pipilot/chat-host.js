// The chat as the extension keeps it: one conversation, drawn by every open view of it (the side panel and the editor
// tab). A view that opens late is given what happened so far, so moving between them loses nothing.
const vscode = require('vscode');
const crypto = require('node:crypto');

// The events that make up the conversation; the rest is state, of which only the latest counts.
const STORY = new Set(['user', 'text', 'tool', 'toolResult', 'permission', 'question', 'answered', 'error', 'notice', 'end']);
const STATE = new Set(['account', 'usage', 'skills', 'sessions', 'changes', 'autoApprove', 'computerUse', 'signInUrl', 'title']);

module.exports = class ChatHost {
	constructor(extensionUri, onMessage) {
		this.media = vscode.Uri.joinPath(extensionUri, 'media');
		this.onMessage = onMessage;
		this.views = new Set();
		this.clear();
		this.state = {};
		this.draft = { text: '', mode: 'agent' };
	}
	clear() { this.story = []; this.queued = []; this.busy = false; }

	attach(webview, place) {
		const uri = name => webview.asWebviewUri(vscode.Uri.joinPath(this.media, name));
		const nonce = crypto.randomBytes(16).toString('base64url');
		const view = { webview, place };
		this.views.add(view);
		webview.options = { enableScripts: true, localResourceRoots: [this.media] };
		webview.onDidReceiveMessage(message => this.onMessage(message, view));
		webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; font-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'"><link rel="stylesheet" href="${uri('chat.css')}"></head><body data-place="${place}" data-logo="${uri('logo.svg')}"><div id="app"></div><script nonce="${nonce}" src="${uri('render.js')}"></script><script nonce="${nonce}" src="${uri('chat.js')}"></script></body></html>`;
		return { dispose: () => this.views.delete(view) };
	}

	/** Everything a view needs to draw itself from nothing. */
	open(view, facts) {
		view.webview.postMessage({ type: 'init', ...facts, draft: this.draft });
		for (const message of Object.values(this.state)) view.webview.postMessage(message);
		view.webview.postMessage({ type: 'story', events: this.story, queued: this.queued, busy: this.busy, since: this.since });
	}

	post(message) {
		const now = Date.now();
		if (message.type === 'busy') {
			if (message.busy && !this.busy) this.since = now;
			if (!message.busy && this.busy) this.post({ type: 'end', ms: now - this.since });
			this.busy = message.busy;
			message = { ...message, since: this.since };
		}
		if (STORY.has(message.type)) {
			const last = this.story.at(-1);
			if (message.type === 'text' && last?.type === 'text') last.text += message.text;
			else this.story.push({ ...message });
		}
		if (STATE.has(message.type)) this.state[message.type] = message;
		// The latest account says how sign-in ended, so the link to it is over.
		if (message.type === 'account') delete this.state.signInUrl;
		if (message.type === 'queued') this.queued.push(message);
		if (message.type === 'unqueued' || message.type === 'delivered') this.queued = this.queued.filter(({ id }) => id !== message.id);
		if (message.type === 'returned' && message.all) this.queued = [];
		for (const { webview } of this.views) webview.postMessage(message);
	}

	/** Another conversation: a new one, or `events` of a saved one. */
	reset(events = [], title) {
		this.clear();
		this.story = events;
		delete this.state.changes;
		this.post({ type: 'title', title });
		for (const { webview } of this.views) webview.postMessage({ type: 'story', events, queued: [], busy: false, reset: true });
	}
};
