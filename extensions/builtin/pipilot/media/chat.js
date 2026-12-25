(() => {
	const host = acquireVsCodeApi();
	const post = message => host.postMessage(message);
	/** el('div', {class: 'x', onclick}, ...children): text stays text, never HTML. */
	const el = (tag, props = {}, ...children) => {
		const node = document.createElement(tag);
		for (const [key, value] of Object.entries(props)) key.startsWith('on') ? node.addEventListener(key.slice(2), value) : value !== undefined && value !== false && node.setAttribute(key, value === true ? '' : value);
		node.append(...children.filter(child => child !== undefined && child !== null));
		return node;
	};
	const TIER = { nitro: 'Nitro', pilot: 'Pilot', lite: 'Lite' };
	const TOOL = { read_file: 'Read', write_file: 'Write', edit_file: 'Edit', multi_edit: 'Edit', list_files: 'List', glob: 'Find', grep: 'Search', bash: 'Run', run_command: 'Run', web_search: 'Web search', web_fetch: 'Read page', todo_write: 'Plan', mcp__ide__preview: 'Preview', mcp__pipilot__publish_instant: 'Publish', mcp__pipilot__research: 'Research' };
	const toolName = name => TOOL[name.toLowerCase()] ?? name.replace(/^mcp__(pipilot_account|pipilot|ide)__/, '').replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
	const toolDetail = input => input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.query ?? input.url ?? [input.action, input.target, input.ref, input.text].filter(Boolean).join(' ');

	/** What a tool wants to do, as a person would want to see it: the command, the changed lines or the new file. */
	function asked(input) {
		if (input.command) return [input.command];
		const edits = (input.edits ?? [input]).map(edit => [edit.old_string ?? edit.old_text, edit.new_string ?? edit.new_text]).filter(([from, to]) => from !== undefined || to !== undefined);
		const lines = (text, sign, name) => text ? text.split('\n').slice(0, 60).map(line => el('span', { class: name }, `${sign} ${line}\n`)) : [];
		if (edits.length) return edits.flatMap(([from, to]) => [...lines(from, '-', 'del'), ...lines(to, '+', 'ins')]);
		return [String(input.content ?? JSON.stringify(input, null, 2)).slice(0, 3000)];
	}

	let state = { hasFolder: true, signedIn: undefined, busy: false };
	let reply, replyText = '';
	const tools = new Map();

	const log = el('div', { class: 'log', role: 'log', 'aria-live': 'polite' });
	const working = el('div', { class: 'working', hidden: true }, el('i'), 'Working');
	const box = el('textarea', { rows: 2, 'aria-label': 'Message PiPilot', placeholder: 'Describe what to build or change' });
	const tier = el('select', { 'aria-label': 'Model', onchange: () => post({ type: 'tier', value: tier.value }) });
	const auto = el('button', { class: 'flat', 'aria-pressed': 'false', title: 'When off, PiPilot asks before it edits files or runs commands', onclick: () => post({ type: 'autoApprove', value: auto.getAttribute('aria-pressed') !== 'true' }) }, 'Ask first');
	const sendButton = el('button', { class: 'send', onclick: () => state.busy && !box.value.trim() ? post({ type: 'stop' }) : submit() });
	const composer = el('div', { class: 'composer' }, box, el('div', { class: 'bar' }, tier, auto, el('button', { class: 'flat', onclick: () => post({ type: 'preview' }) }, 'Preview'), sendButton));
	const plan = el('div', { class: 'plan' });
	const changes = el('details', { class: 'changes', hidden: true });
	const waiting = el('div', { class: 'waiting', 'aria-label': 'Waiting to be sent' });
	document.getElementById('app').append(log, changes, waiting, composer, plan);

	const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 60;
	function add(node) { const follow = atEnd(); log.querySelector('.empty')?.remove(); log.append(node, working); if (follow) log.scrollTop = log.scrollHeight; return node; }

	// A small Markdown subset, built as DOM nodes so nothing the model writes can become markup.
	function inline(text) {
		return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https:[^)\s]+\)|https:\/\/[^\s)<>]+)/).map(part => {
			if (/^`.+`$/.test(part)) return el('code', {}, part.slice(1, -1));
			if (/^\*\*.+\*\*$/.test(part)) return el('strong', {}, part.slice(2, -2));
			const link = /^\[([^\]]+)\]\((https:[^)]+)\)$/.exec(part) ?? (/^https:\/\//.test(part) ? [, part, part] : undefined);
			return link ? el('a', { href: '#', title: link[2], onclick: event => { event.preventDefault(); post({ type: 'openExternal', url: link[2] }); } }, link[1]) : part;
		});
	}
	function markdown(node, text) {
		node.replaceChildren();
		text.split(/(```[^\n]*\n[\s\S]*?(?:```|$))/).forEach(chunk => {
			if (chunk.startsWith('```')) { node.append(el('pre', {}, el('code', {}, chunk.replace(/^```[^\n]*\n/, '').replace(/\n?```$/, '')))); return; }
			let list;
			for (const block of chunk.split(/\n+/)) {
				if (!block.trim()) continue;
				const item = /^\s*(?:[-*]|\d+\.)\s+(.*)/.exec(block);
				if (item) { list ??= node.appendChild(el('ul')); list.append(el('li', {}, ...inline(item[1]))); continue; }
				list = undefined;
				const heading = /^#{1,6}\s+(.*)/.exec(block);
				node.append(el(heading ? 'h3' : 'p', {}, ...inline(heading ? heading[1] : block)));
			}
		});
	}

	function empty() {
		if (log.querySelector('.user, .reply')) return;
		const logo = el('img', { src: document.body.dataset.logo, alt: '' });
		const button = (label, onclick) => el('button', { class: 'primary', onclick }, label);
		let parts;
		if (!state.hasFolder) parts = [el('h1', {}, 'Open a project to start'), el('p', {}, 'PiPilot works on the files in the folder you open.'), button('Open folder', () => post({ type: 'openFolder' }))];
		else if (!state.trusted) parts = [el('h1', {}, 'Do you trust this folder?'), el('p', {}, 'PiPilot runs code from your project to build and preview it. Continue if you made it or know who did.'), button('Choose trust', () => post({ type: 'trust' }))];
		else if (state.signInUrl) parts = [el('h1', {}, 'Finish in your browser'), el('p', {}, 'This page continues by itself once you have signed in.'), el('div', { class: 'row' }, button('Open again', () => post({ type: 'openExternal', url: state.signInUrl })), el('button', { onclick: event => { post({ type: 'copy', text: state.signInUrl }); event.target.textContent = 'Link copied'; } }, 'Copy link'))];
		else if (state.signedIn === false) parts = [el('h1', {}, 'Sign in to PiPilot'), el('p', {}, 'Use the account you already have. Your plan and projects come with it, and new accounts are free.'), button('Sign in', () => post({ type: 'signIn' }))];
		else if (state.signedIn === undefined) parts = [el('p', {}, 'Connecting')];
		else {
			const starters = ['Explain how this project is put together', 'Open the preview and test the main screen', 'Find and fix a bug'];
			parts = [el('h1', {}, `What should we build in ${state.folder}?`), el('div', { class: 'starters' }, ...starters.map(text => el('button', { onclick: () => { box.value = text; resize(); box.focus(); } }, text)))];
		}
		log.replaceChildren(el('div', { class: 'empty' }, logo, ...parts), working);
	}

	function refresh() {
		composer.hidden = plan.hidden = !(state.hasFolder && state.signedIn);
		working.hidden = !state.busy;
		sendState();
		empty();
	}
	function sendState() {
		const stop = state.busy && !box.value.trim();
		sendButton.disabled = !state.busy && !box.value.trim();
		sendButton.setAttribute('aria-label', stop ? 'Stop' : 'Send');
		sendButton.textContent = stop ? '■' : '↑';
	}
	function resize() { box.style.height = 'auto'; box.style.height = `${box.scrollHeight}px`; sendState(); }
	function submit() {
		const text = box.value.trim();
		if (!text) return;
		if (!state.busy) { add(el('div', { class: 'user' }, text)); reply = undefined; }
		box.value = '';
		resize();
		log.scrollTop = log.scrollHeight;
		post({ type: 'prompt', text });
	}
	box.addEventListener('input', resize);
	box.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit(); } });

	function showPlan(usage) {
		plan.replaceChildren();
		if (!usage) return;
		const { premiumUsed, premiumLimit, standardUsed, standardLimit } = usage;
		const left = (used, limit) => limit < 0 ? 'Unlimited' : String(Math.max(0, limit - used));
		let text;
		if (premiumLimit === undefined) text = `${premiumUsed + standardUsed} prompts used today`;
		else if (premiumLimit < 0) text = 'Unlimited prompts';
		else if (premiumUsed < premiumLimit) text = `${left(premiumUsed, premiumLimit)} of ${premiumLimit} premium prompts left today`;
		else text = standardLimit >= 0 && standardUsed >= standardLimit ? 'No prompts left today' : `Premium used up. ${left(standardUsed, standardLimit)} standard left today`;
		plan.append(el('span', {}, text), usage.plan ? el('button', { title: 'See plans', onclick: () => post({ type: 'openExternal', url: 'https://pipilot.dev/pricing' }) }, usage.plan) : '');
	}
	function setAuto(on) { auto.setAttribute('aria-pressed', String(on)); auto.textContent = on ? 'Auto-approve' : 'Ask first'; }

	const on = {
		init: message => { Object.assign(state, message, { type: undefined }); setAuto(message.autoApprove); refresh(); },
		account: message => {
			state.signedIn = message.signedIn; state.signInUrl = undefined;
			tier.replaceChildren(...message.tiers.map(id => el('option', { value: id }, TIER[id] ?? id)));
			tier.value = message.tier;
			if (message.error) add(el('div', { class: 'error' }, message.error));
			refresh();
		},
		trusted: () => { state.trusted = true; refresh(); },
		signInUrl: message => { state.signInUrl = message.url; refresh(); },
		changes: message => {
			changes.hidden = !message.files.length;
			const act = (label, type) => el('button', { onclick: event => { event.preventDefault(); post({ type }); } }, label);
			changes.replaceChildren(
				el('summary', {}, el('span', { class: 'count' }, `${message.files.length} ${message.files.length === 1 ? 'file' : 'files'} changed`), act('Review', 'reviewAll'), act('Undo', 'undoChanges'), act('Keep', 'keepChanges')),
				...message.files.map(file => el('div', { class: 'file' }, el('button', { class: 'name', title: file.path, onclick: () => post({ type: 'reviewFile', path: file.path }) }, file.path), el('span', { class: 'notice' }, { A: 'new', D: 'deleted' }[file.status] ?? ''), el('button', { 'aria-label': `Undo ${file.path}`, title: 'Undo this file', onclick: () => post({ type: 'undoChanges', path: file.path }) }, '↶'))));
		},
		queued: message => waiting.append(el('div', { class: 'wait', 'data-id': message.id }, el('span', {}, message.text), el('button', { 'aria-label': 'Remove this message', title: 'Remove', onclick: () => post({ type: 'unqueue', id: message.id }) }, '×'))),
		unqueued: message => waiting.querySelector(`[data-id="${CSS.escape(message.id)}"]`)?.remove(),
		delivered: message => { const node = waiting.querySelector(`[data-id="${CSS.escape(message.id)}"]`); if (!node) return; node.remove(); reply = undefined; add(el('div', { class: 'user' }, node.firstChild.textContent)); },
		returned: message => { if (message.all) waiting.replaceChildren(); box.value = [...message.texts, box.value].filter(Boolean).join('\n'); resize(); },
		usage: message => showPlan(message.usage),
		autoApprove: message => setAuto(message.value),
		busy: message => { state.busy = message.busy; if (!message.busy) for (const ask of log.querySelectorAll('.ask')) ask.remove(); refresh(); },
		text: message => { if (!reply) { reply = add(el('div', { class: 'reply' })); replyText = ''; } replyText += message.text; const follow = atEnd(); markdown(reply, replyText); if (follow) log.scrollTop = log.scrollHeight; },
		tool: message => {
			reply = undefined;
			const detail = String(toolDetail(message.input) ?? '');
			const file = message.input.file_path ?? message.input.path;
			const what = el('span', { class: 'what', title: detail, onclick: file && (event => { event.preventDefault(); post({ type: 'openFile', path: file }); }) || (() => {}) }, detail);
			tools.set(message.id, add(el('details', { class: 'tool' }, el('summary', {}, el('span', { class: 'dot' }), el('b', {}, toolName(message.name)), what))));
		},
		toolResult: message => { const node = tools.get(message.id); if (!node) return; node.classList.add(message.isError ? 'bad' : 'done'); if (message.text) node.append(el('pre', {}, message.text)); },
		permission: message => {
			const answer = value => { card.remove(); post({ type: 'answer', id: message.id, value }); };
			const name = toolName(message.tool);
			const file = message.input.file_path ?? message.input.path;
			const card = add(el('div', { class: 'ask', role: 'group', 'aria-label': 'PiPilot needs your OK' },
				el('strong', {}, file ? `${name} ${file}?` : `${name}?`), el('pre', {}, ...asked(message.input)),
				el('div', { class: 'row' }, el('button', { class: 'primary', onclick: () => answer('allow') }, 'Allow'), el('button', { onclick: () => answer('always') }, `Always allow ${name}`), el('button', { onclick: () => answer('deny') }, 'Deny'))));
			log.scrollTop = log.scrollHeight;
		},
		error: message => { reply = undefined; add(el('div', { class: 'error', role: 'alert' }, message.text)); state.signInUrl = undefined; },
		notice: message => add(el('div', { class: 'notice' }, message.text)),
		cleared: () => { log.replaceChildren(working); reply = undefined; tools.clear(); refresh(); },
		quote: message => { box.value = `${message.text}\n${box.value}`; resize(); box.focus(); },
		history: message => { log.replaceChildren(working); reply = undefined; for (const { role, text } of message.messages) if (role === 'user') add(el('div', { class: 'user' }, text)); else markdown(add(el('div', { class: 'reply' })), text); log.scrollTop = log.scrollHeight; refresh(); },
		sessions: message => {
			log.replaceChildren(el('div', { class: 'empty' }, el('h1', {}, message.sessions.length ? 'Earlier chats' : 'No earlier chats in this folder'),
				el('div', { class: 'starters' }, ...message.sessions.map(row => el('button', { onclick: () => post({ type: 'open', id: row.id }) }, row.title, el('div', { class: 'notice' }, new Date(row.updatedAt).toLocaleString()))))), working);
		},
	};
	addEventListener('message', event => { if (Object.hasOwn(on, event.data?.type)) on[event.data.type](event.data); });
	refresh();
	post({ type: 'ready' });
})();
