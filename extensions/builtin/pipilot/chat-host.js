// The chat as the extension keeps it: one conversation, drawn by every open view of it (the side panel and the editor
// tab). A view that opens late is given what happened so far, so moving between them loses nothing.

// The events that make up the conversation; the rest is state, of which only the latest counts.
const STORY = new Set(['user', 'text', 'tool', 'toolResult', 'permission', 'question', 'answered', 'error', 'notice', 'end']);
const STATE = new Set(['account', 'usage', 'skills', 'sessions', 'changes', 'autoApprove', 'computerUse', 'signInUrl', 'title', 'free', 'models', 'cloud', 'always']);
/** The state that belongs to one conversation rather than to the person. */
const OWN = new Set(['title', 'changes']);

class ChatHost {
	constructor(onMessage) {
		this.onMessage = onMessage;
		this.views = new Set();
		this.clear();
		this.state = {};
		this.draft = { text: '', mode: 'agent' };
	}
	clear() { this.story = []; this.queued = []; this.busy = false; }

	attach(webview, place) {
		const view = { webview, place };
		this.views.add(view);
		webview.onDidReceiveMessage(message => this.onMessage(message, view));
		// The IDE draws the chat itself (native/crates/app/src/workbench/chat.rs) once the view has something to show.
		webview.html = '<!doctype html><title>PiPilot</title>';
		return { dispose: () => this.views.delete(view) };
	}

	/** Everything a view needs to draw itself from nothing. */
	open(view, facts) {
		view.webview.postMessage({ type: 'init', ...facts, draft: this.draft });
		for (const message of Object.values(this.state)) view.webview.postMessage(message);
		view.webview.postMessage({ type: 'story', events: this.story, queued: this.queued, busy: this.busy, since: this.since });
	}

	post(message) {
		// A run in the cloud tells when it happened.
		const now = message.at ?? Date.now();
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
		if (message.type === 'queueOrder') this.queued.sort((a, b) => message.ids.indexOf(a.id) - message.ids.indexOf(b.id));
		if (message.type === 'returned' && message.all) this.queued = [];
		for (const { webview } of this.views) webview.postMessage(message);
	}

	/** The conversation as it is now, to go on behind another one. */
	aside() {
		const host = new ChatHost(() => {});
		Object.assign(host, { story: structuredClone(this.story), queued: [...this.queued], busy: this.busy, since: this.since, state: Object.fromEntries(Object.entries(this.state).filter(([type]) => OWN.has(type))) });
		return host;
	}
	/** Shows another conversation, also one that is under way. */
	turnTo({ story, queued, busy, since }, title) {
		Object.assign(this, { story: structuredClone(story), queued: [...queued], busy, since });
		delete this.state.changes;
		this.post({ type: 'title', title });
		for (const { webview } of this.views) webview.postMessage({ type: 'story', events: this.story, queued: this.queued, busy, since, reset: true });
	}
	/** Whether a message is about the person or the IDE, whichever conversation is on the screen. */
	static shared(type) { return STATE.has(type) && !OWN.has(type); }

	/** Another conversation: a new one, or `events` of a saved one. */
	reset(events = [], title) {
		this.clear();
		this.story = events;
		delete this.state.changes;
		this.post({ type: 'title', title });
		for (const { webview } of this.views) webview.postMessage({ type: 'story', events, queued: [], busy: false, reset: true });
	}
}
module.exports = ChatHost;
