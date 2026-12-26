'use strict';
(() => {
	const host = acquireVsCodeApi();
	const post = message => host.postMessage(message);
	const command = name => post({ type: 'command', command: name });
	const act = { openExternal: url => post({ type: 'openExternal', url }), openFile: path => post({ type: 'openFile', path }), copy: text => post({ type: 'copy', text }), insert: text => post({ type: 'insert', text }) };
	const inTab = document.body.dataset.place === 'tab';
	const state = { hasFolder: true, trusted: true, busy: false, mode: 'agent', tier: undefined, tiers: [], auto: false, skills: [], sessions: [], images: [], usage: undefined };

	const TIER = { nitro: ['Nitro', 'Quick, with an eye for design', 'bolt'], pilot: ['Pilot', 'Smartest, for hard work', 'spark'], lite: ['Lite', 'Fast, for small changes', 'cloud'] };
	const MODE = { agent: ['Agent', 'Builds, edits and tests', 'infinity', 'Describe what to build or change'], plan: ['Plan', 'Studies the project and writes a plan first', 'map', 'Describe an idea to plan'], ask: ['Ask', 'Answers questions, changes nothing', 'question', 'Ask about this project'] };

	// ---- What each tool looks like -----------------------------------------------------------------------------------
	const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
	const base = path => String(path ?? '').replace(/\/$/, '').split('/').pop();
	const fileOf = input => input.file_path ?? input.path;
	const LOOK = { read_file: ['Read', 'Reading', 'file'], list_files: ['Listed', 'Listing', 'folder'], glob: ['Found files', 'Finding files', 'search'], grep: ['Searched', 'Searching', 'search'], web_search: ['Searched the web', 'Searching the web', 'globe'], web_fetch: ['Read page', 'Reading page', 'globe'], tool_search: ['Looked up tools', 'Looking up tools', 'search'] };
	const EDITS = { write_file: 'Wrote', edit_file: 'Edited', multi_edit: 'Edited', delete_file: 'Deleted' };
	const COMPUTER = { picture: ['Looked at your screen', 'Looking at your screen'], open: ['Opened an app', 'Opening an app'], click: ['Clicked', 'Clicking'], type: ['Typed', 'Typing'], key: ['Pressed keys', 'Pressing keys'], scroll: ['Scrolled', 'Scrolling'], drag: ['Dragged', 'Dragging'], move: ['Moved the pointer', 'Moving the pointer'], wait: ['Waited', 'Waiting'], apps: ['Listed your open apps', 'Listing your open apps'] };
	const PREVIEW = { open: ['Opened the preview', 'Opening the preview'], screen: ['Looked at the screen', 'Looking at the screen'], tap: ['Tapped', 'Tapping'], type: ['Typed', 'Typing'], scroll: ['Scrolled', 'Scrolling'], back: ['Went back', 'Going back'], reload: ['Reloaded the page', 'Reloading the page'], console: ['Read the console', 'Reading the console'], picture: ['Took a picture of the page', 'Taking a picture of the page'] };
	const LOOKED = { problems: ['Checked problems', 'Checking problems'], definition: ['Found definition', 'Finding definition'], references: ['Found uses', 'Finding uses'], hover: ['Read about', 'Reading about'], symbols: ['Read outline', 'Reading outline'], extensions: ['Checked extensions', 'Checking extensions'], store: ['Searched extensions', 'Searching extensions'], commands: ['Looked up commands', 'Looking up commands'], settings: ['Read settings', 'Reading settings'], themes: ['Read themes', 'Reading themes'] };
	const CHANGED = { command: ['Ran command', 'Running command', 'Run this IDE command?'], install: ['Installed', 'Installing', 'Install this extension?'], uninstall: ['Uninstalled', 'Uninstalling', 'Uninstall this extension?'], setting: ['Changed setting', 'Changing setting', 'Change this setting?'], shortcut: ['Set shortcut', 'Setting shortcut', 'Set this shortcut?'], rename: ['Renamed', 'Renaming', 'Rename it everywhere?'], format: ['Formatted', 'Formatting', 'Format this file?'], extension: ['Built extension', 'Building extension', 'Build and install this extension?'] };
	/** What a change of the IDE does, as a person would read it. */
	// Apps in which typing is as good as running any command.
	const POWERFUL = /term|console|konsole|powershell|command prompt|shell|iterm|kitty|ghostty|warp|finder|explorer|files|nautilus|dolphin|settings|preferences|registry|activity monitor|task manager/i;
	const computerText = ({ app }) => app
		? `PiPilot will use the mouse and keyboard in ${app}, as you.${POWERFUL.test(app) ? `\n${app} can change your computer and files. Watch what it does.` : ''}\nYour answer counts for this chat. Press Stop at the top of the screen to end it.`
		: 'PiPilot will take pictures of your whole screen, with everything that is open on it, and send them to the AI model. Close what is private first.\nYour answer counts for this chat.';
	const siteText = site => `PiPilot will read ${site} in the browser tab and can press and type there. If you are signed in to it, it acts as you.\nYour answer counts until you close the IDE.`;
	const changeText = ({ action, id, args, key, value, scope, when, path, symbol, name, contributes, code }) => ({ command: [id, ...args ?? []].map(part => typeof part === 'string' ? part : JSON.stringify(part)).join('\n'), install: `${id}\nExtensions run with full access to your computer. Allow ones you know.`, uninstall: id, setting: `${key}: ${value === null || value === undefined ? 'back to the default' : JSON.stringify(value)}${scope === 'project' ? '\nIn this project only' : ''}`, shortcut: `${key}  runs  ${id}${when ? `\nwhen ${when}` : ''}`, rename: `${symbol} to ${value}\nfrom ${path}`, format: path, extension: `${name ?? id}\n\n${JSON.stringify(contributes ?? {}, null, 2)}\n\n${code ?? ''}` })[action];
	/**
	 * The title the agent wrote for a step (the SDK asks for one with every tool call), or nothing when it left it out or
	 * repeated the one before, as the web builder does it. It never stands in for what a permission question shows.
	 */
	let lastTitle;
	function titled(input) {
		const words = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim() : '';
		const title = words.length > 70 ? `${words.slice(0, 69).replace(/\s+\S*$/, '')}…` : words;
		if (!title || title === lastTitle) return undefined;
		return lastTitle = title;
	}
	/** { kind, done, doing, detail, glyph } for a tool call. */
	function look({ name, input }) {
		const id = name.toLowerCase();
		if (LOOK[id]) return { kind: 'explore', done: LOOK[id][0], doing: LOOK[id][1], glyph: LOOK[id][2], detail: String(base(fileOf(input)) || input.pattern || input.query || input.url || ''), file: id === 'read_file' ? fileOf(input) : undefined };
		if (EDITS[id]) return { kind: 'edit', done: EDITS[id], doing: id === 'write_file' ? 'Writing' : id === 'delete_file' ? 'Deleting' : 'Editing', glyph: 'edit', detail: base(fileOf(input)), file: fileOf(input) };
		if (/^(bash|run_command)$/.test(id)) return { kind: 'run', done: 'Ran', doing: 'Running', glyph: 'terminal', detail: String(input.command ?? '') };
		if (id === 'todo_write') return { kind: 'todo', doing: 'Planning' };
		if (id === 'ask_user_question') return { kind: 'hidden', doing: 'Asking you' };
		if (id === 'mcp__ide__preview') { const [done, doing] = PREVIEW[input.action] ?? ['Used the preview', 'Using the preview']; return { kind: 'step', done, doing, glyph: input.site || input.url || input.target === 'web' ? 'globe' : 'phone', detail: [input.url ?? input.target, input.text].filter(Boolean).join(' '), question: input.site && `Let PiPilot use ${input.site}?` }; }
		if (id === 'mcp__ide__computer') { const [done, doing] = COMPUTER[input.action] ?? ['Used the computer', 'Using the computer']; return { kind: 'step', done, doing, glyph: 'computer', detail: String(input.app ?? input.text ?? input.keys ?? ''), question: input.screen === true ? 'Let PiPilot see your screen?' : input.app && `Let PiPilot use ${input.app}?` }; }
		if (id === 'mcp__ide__look') { const [done, doing] = LOOKED[input.action] ?? ['Asked the IDE', 'Asking the IDE']; return { kind: 'explore', done, doing, glyph: input.action === 'store' || input.action === 'extensions' ? 'box' : 'search', detail: String(input.symbol ?? base(input.path) ?? '') || String(input.query ?? '') }; }
		if (id === 'mcp__ide__change') { const [done, doing, question] = CHANGED[input.action] ?? ['Changed the IDE', 'Changing the IDE']; return { kind: 'step', done, doing, question, glyph: ['install', 'uninstall', 'extension'].includes(input.action) ? 'box' : 'gear', detail: String(input.action === 'setting' ? input.key : input.action === 'rename' ? `${input.symbol} to ${input.value}` : input.action === 'shortcut' ? `${input.key} for ${input.id}` : input.name ?? input.id ?? base(input.path) ?? '') }; }
		const words = name.replace(/^mcp__(pipilot_account|pipilot|ide)__/, '').replace(/^mcp__/, '').replaceAll('_', ' ').trim();
		const label = words.charAt(0).toUpperCase() + words.slice(1);
		return { kind: 'step', done: label, doing: label, glyph: name.startsWith('mcp__pipilot') ? 'cloud' : 'spark', detail: String(input.description ?? input.query ?? input.name ?? input.skill ?? '') };
	}
	function changesOf({ name, input }) {
		if (name.toLowerCase() === 'write_file') return lineChanges('', String(input.content ?? ''));
		return (input.edits ?? [input]).flatMap(edit => lineChanges(edit.old_string ?? edit.old_text ?? '', edit.new_string ?? edit.new_text ?? ''));
	}
	const seconds = ms => ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60_000)}m ${Math.round(ms % 60_000 / 1000)}s`;

	// ---- The page ----------------------------------------------------------------------------------------------------
	const app = document.getElementById('app');
	const thread = el('div', { class: 'thread' });
	const log = el('div', { class: 'log', role: 'log', 'aria-label': 'Conversation' }, thread);
	const now = el('div', { class: 'now', role: 'status' }, el('i', { class: 'ember' }), el('span', { class: 'label' }), el('time'));
	const latest = el('button', { class: 'latest', hidden: true, title: 'Go to the latest message', onclick: () => { log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' }); } }, icon('chevron'));
	const asks = el('div', { class: 'asks' });
	const todos = el('details', { class: 'tray todos', hidden: true });
	const changed = el('details', { class: 'tray changed', hidden: true });
	const queue = el('div', { class: 'tray queue', hidden: true });
	const pictures = el('div', { class: 'pictures', hidden: true });
	const box = el('textarea', { rows: 1, 'aria-label': 'Message PiPilot', spellcheck: 'true' });
	const pill = (name, onclick) => el('button', { class: `pill ${name}`, 'aria-haspopup': 'menu', onclick });
	const modePill = pill('mode', () => openMenu(modePill, modeMenu()));
	const tierPill = pill('tier', () => openMenu(tierPill, tierMenu()));
	const autoPill = pill('auto', () => openMenu(autoPill, autoMenu()));
	const sendButton = el('button', { class: 'send', onclick: () => state.busy && !ready() ? post({ type: 'stop' }) : submit() });
	const more = el('button', { class: 'round', title: 'Add context', 'aria-label': 'Add context', 'aria-haspopup': 'menu', onclick: () => openMenu(more, addMenu()) }, icon('plus', 18));
	const composer = el('div', { class: 'composer' }, pictures, box, el('div', { class: 'bar' }, more, modePill, tierPill, autoPill, sendButton));
	const foot = el('div', { class: 'foot' });
	const menu = el('div', { class: 'menu', role: 'menu', hidden: true });
	const dock = el('div', { class: 'dock' }, el('div', { class: 'horizon' }), latest, el('div', { class: 'stack' }, asks, todos, changed, queue), composer, foot);
	const drawer = el('aside', { class: 'drawer', hidden: true, 'aria-label': 'Chat history' });
	const title = el('span', { class: 'title' });
	const top = el('header', {}, el('img', { src: document.body.dataset.logo, alt: '' }), title,
		el('button', { class: 'round', title: 'New chat', 'aria-label': 'New chat', onclick: () => command('pipilot.newChat') }, icon('plus', 18)),
		el('button', { class: 'round', title: 'Chat history', 'aria-label': 'Chat history', onclick: () => { post({ type: 'sessions' }); showHistory(); } }, icon('clock', 18)),
		el('button', { class: 'round', title: 'Move to the side panel', 'aria-label': 'Move to the side panel', onclick: () => command('pipilot.openInSide') }, icon('side', 18)));
	app.append(...inTab ? [top] : [], el('div', { class: 'stage' }, log, dock), drawer, menu);

	const near = () => log.scrollHeight - log.scrollTop - log.clientHeight < 90;
	let pinned = true;
	log.addEventListener('scroll', () => { pinned = near(); latest.hidden = pinned; }, { passive: true });
	const follow = () => { if (pinned) log.scrollTop = log.scrollHeight; };
	new ResizeObserver(() => { follow(); pills(); }).observe(log);

	// ---- The conversation --------------------------------------------------------------------------------------------
	let turn, reply, group, lastPrompt, drawing = false;
	const calls = new Map();
	function place(node) { turn ??= thread.appendChild(el('section', { class: 'turn' })); turn.append(node); if (!drawing) follow(); return node; }
	function finishReply() { if (reply?.timer) { cancelAnimationFrame(reply.timer); draw(reply); } reply = undefined; }
	function draw(target) { target.timer = 0; markdown(target.node, target.text, act); if (!drawing) follow(); }

	/** Closes the run of steps. It folds to its title, unless the person opened or closed it. */
	function endGroup() { if (group?.node && !group.touched) group.node.open = false; group?.node?.classList.remove('live'); group = undefined; }
	/** Steps that follow each other share one fold, titled as the newest of them; a step on its own is just its row. */
	function join(row, shape) {
		if (!group) { group = { rows: [{ row, shape }] }; place(row); return group; }
		if (!group.node) {
			const own = group;
			const label = el('span', { class: 'sum' }); const total = el('span', { class: 'total' }); const failed = el('span', { class: 'failed' }); const box = el('div', { class: 'rows' });
			own.node = el('details', { class: 'steps live', open: true }, el('summary', { onclick: () => { own.touched = true; } }, label, total, failed, icon('right', 14)), box);
			Object.assign(own, { label, total, failed, box });
			own.rows[0]?.row.replaceWith(own.node);
			if (!own.node.isConnected) place(own.node);
			box.append(...own.rows.map(({ row }) => row));
		}
		group.rows.push({ row, shape });
		group.box.append(row);
		count(group);
		if (!drawing) follow();
		return group;
	}
	function count(own) {
		if (!own.node) return;
		const last = own.rows.at(-1)?.row;
		own.label.replaceChildren(...last ? [...last.querySelectorAll('.glyph, b, .detail')].map(part => part.cloneNode(true)) : ['Skipped']);
		own.total.textContent = own.rows.length > 1 ? plural(own.rows.length, 'step') : '';
		const bad = own.rows.filter(({ row }) => row.classList.contains('bad')).length;
		own.failed.textContent = bad ? `${bad} failed` : '';
	}
	/** One step: a line that opens to what it did. A file that was read opens in the editor instead. */
	function step(message, shape) {
		const lines = shape.kind === 'edit' ? changesOf(message) : [];
		const [added, removed] = ['+', '-'].map(sign => lines.filter(([kind]) => kind === sign).length);
		const about = titled(message.input) ?? (shape.kind === 'run' && message.input.description);
		const verb = el('b', {}, about || shape.doing);
		const open = event => { event.preventDefault(); act.openFile(shape.file); };
		const failed = el('span', { class: 'failed' });
		const parts = [el('span', { class: 'glyph' }, icon(shape.glyph)), verb, (!about || shape.file) && el(shape.kind === 'run' ? 'code' : 'span', { class: 'detail', title: shape.file ?? shape.detail }, shape.detail), added > 0 && el('span', { class: 'plus' }, `+${added}`), removed > 0 && el('span', { class: 'minus' }, `−${removed}`), failed];
		doing(about || [shape.doing, shape.detail].filter(Boolean).join(' ').slice(0, 80));
		const row = shape.kind === 'explore' && shape.file
			? el('button', { class: 'step flat live', title: `Open ${shape.file}`, onclick: open }, ...parts)
			: el('details', { class: 'step live' }, el('summary', {}, ...parts, icon('right', 14)), lines.length > 0 && diff(lines, languageOf(shape.file), 200),
				lines.length > 0 && el('button', { class: 'openfile', onclick: open }, `Open ${shape.detail}`), shape.kind === 'run' && el('pre', { class: 'output' }, ...paint(shape.detail, 'sh')));
		if (row.tagName === 'DETAILS' && row.children.length === 1) row.classList.add('flat');
		const own = join(row, shape);
		const drop = instead => { own.rows = own.rows.filter(entry => entry.row !== row); instead ? row.replaceWith(instead) : row.remove(); if (own.node && !own.box.children.length) own.node.remove(); count(own); };
		return { drop, finish(result) {
			row.classList.remove('live');
			row.classList.toggle('bad', !!result.isError);
			failed.textContent = result.isError ? 'Failed' : '';
			if (!about) verb.textContent = shape.done;
			if (result.text?.trim() && row.tagName === 'DETAILS' && (result.isError || shape.kind !== 'edit')) { if (result.isError) row.querySelector('.diff')?.remove(); row.append(el('pre', { class: 'output' }, result.text)); row.classList.remove('flat'); }
			count(own);
		} };
	}
	function showTodos(list) {
		if (!Array.isArray(list) || !list.length) return;
		const done = list.filter(({ status }) => status === 'completed').length;
		const current = list.find(({ status }) => status === 'in_progress');
		todos.hidden = done === list.length && !state.busy;
		todos.dataset.done = String(done === list.length);
		todos.replaceChildren(el('summary', {}, el('span', { class: 'gauge', style: undefined }, `${done}/${list.length}`), el('span', { class: 'grow' }, done === list.length ? 'Plan finished' : current?.activeForm ?? current?.content ?? 'Plan'), icon('right', 14)),
			el('ol', {}, ...list.map(({ content, status }) => el('li', { class: status }, el('span', { class: 'tick' }, status === 'completed' && icon('check', 12)), content))));
	}

	const doing = text => { state.doing = text; now.querySelector('.label').textContent = text; };
	let clock;
	function setBusy(busy, since) {
		state.busy = busy;
		app.classList.toggle('busy', busy);
		clearInterval(clock);
		if (busy) {
			const tick = () => { now.querySelector('time').textContent = seconds(Date.now() - since); };
			tick(); clock = setInterval(tick, 1000);
			doing(asks.children.length ? 'Waiting for you' : 'Thinking');
			thread.append(now);
		} else { now.remove(); if (todos.dataset.done === 'true') todos.hidden = true; }
		buttons(); pills();
	}

	const draws = {
		user(message) {
			finishReply(); endGroup();
			lastPrompt = message;
			turn = thread.appendChild(el('section', { class: 'turn' }));
			const bubble = el('div', { class: 'user' }, message.mode && message.mode !== 'agent' && el('span', { class: 'tag' }, MODE[message.mode][0]),
				message.images?.length > 0 && el('div', { class: 'shots' }, ...message.images.map(({ type, data }) => el('img', { src: `data:${type};base64,${data}`, alt: 'Attached image' }))));
			const words = el('div', { class: 'words' });
			for (const chunk of message.text.split(/(```[\s\S]*?```)/)) { const fence = /^```([\w-]*)\n?([\s\S]*?)\n?```$/.exec(chunk); if (fence) words.append(el('pre', {}, ...paint(fence[2], fence[1]))); else if (chunk.trim()) words.append(el('p', {}, ...inline(chunk.trim(), act))); }
			bubble.append(words, el('div', { class: 'tools' }, tool('copy', 'Copy', () => act.copy(message.text)), tool('edit', 'Use again', () => setText(message.text))));
			turn.append(bubble);
			if (!drawing) { pinned = true; if (state.busy) thread.append(now); follow(); }
			home();
		},
		text(message) {
			if (!reply) { if (!message.text.trim()) return; endGroup(); reply = { node: place(el('div', { class: 'reply' })), text: '' }; }
			reply.text += message.text;
			if (drawing) draw(reply); else { const target = reply; target.timer ||= requestAnimationFrame(() => draw(target)); }
			doing('Writing');
		},
		tool(message) {
			finishReply();
			const shape = look(message);
			if (shape.kind === 'todo') { showTodos(message.input.todos); return; }
			if (shape.kind === 'hidden') { calls.set(message.id, { message, shape, finish(result) { const [, question, answer] = /^User answered "([\s\S]*)" → ([\s\S]*)$/.exec(result.text ?? '') ?? []; if (answer) place(el('div', { class: 'answered' }, el('span', {}, question), el('b', {}, answer))); } }); return; }
			calls.set(message.id, { ...step(message, shape), message, shape });
		},
		toolResult(message) {
			const call = calls.get(message.id);
			// A refusal by the mode or by the person is not a failure to look at.
			if (call?.drop && /^Permission denied: (Not allowed in|The user declined)/.test(message.text ?? '')) call.drop(/declined/.test(message.text) && el('div', { class: 'step skipped' }, `Skipped: ${call.shape.detail || call.shape.done}`));
			else call?.finish(message);
			calls.delete(message.id);
			doing('Thinking');
		},
		permission(message) {
			const shape = look({ name: message.tool, input: message.input });
			const lines = shape.kind === 'edit' ? changesOf({ name: message.tool, input: message.input }) : [];
			const question = { edit: `${shape.doing === 'Writing' ? 'Write' : shape.doing === 'Deleting' ? 'Delete' : 'Edit'} ${shape.detail}?`, run: 'Run this command?' }[shape.kind] ?? shape.question ?? `${shape.done}?`;
			const answer = value => post({ type: 'answer', id: message.id, value });
			asks.append(el('div', { class: 'ask', 'data-id': message.id, role: 'group', 'aria-label': 'PiPilot needs your OK' },
				el('div', { class: 'head' }, el('span', { class: 'glyph' }, icon('shield')), el('strong', {}, question)),
				lines.length ? diff(lines, languageOf(shape.file), 120) : el('pre', { class: 'output' }, ...shape.kind === 'run' ? paint(message.input.command ?? '', 'sh') : message.input.code ? paint(changeText(message.input), 'js') : [message.tool === 'mcp__ide__computer' ? computerText(message.input) : message.input.site ? siteText(message.input.site) : changeText(message.input) ?? JSON.stringify({ ...message.input, title: undefined }, null, 2).slice(0, 3000)]),
				el('div', { class: 'row' }, el('button', { class: 'primary', onclick: () => answer('allow') }, 'Allow', el('kbd', {}, '↵')), !message.once && el('button', { onclick: () => answer('always') }, shape.kind === 'run' ? 'Always allow commands' : shape.kind === 'edit' ? 'Always allow edits' : 'Always allow this'), el('button', { onclick: () => answer('deny') }, 'Skip'))));
			doing('Waiting for you');
		},
		question(message) {
			const { question, options = [], multiSelect, inputType, allowOther } = message.question;
			const answer = value => post({ type: 'answer', id: message.id, value });
			const chosen = new Set();
			const free = el('input', { type: inputType === 'number' ? 'number' : 'text', placeholder: options.length ? 'Something else' : 'Your answer', 'aria-label': 'Your answer', onkeydown: event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); event.stopPropagation(); done(); } } });
			const done = () => { const value = [...chosen, free.value.trim()].filter(Boolean); if (value.length) answer(value); };
			asks.append(el('div', { class: 'ask question', 'data-id': message.id, role: 'group', 'aria-label': 'PiPilot has a question' },
				el('div', { class: 'head' }, el('span', { class: 'glyph' }, icon('question')), el('strong', {}, question)),
				options.length > 0 && el('div', { class: 'choices' }, ...options.map(({ label, description }) => { const choice = el('button', { 'aria-pressed': multiSelect ? 'false' : undefined, onclick: () => { if (!multiSelect) { answer([label]); return; } chosen.has(label) ? chosen.delete(label) : chosen.add(label); choice.setAttribute('aria-pressed', String(chosen.has(label))); } }, el('b', {}, label), description && el('span', {}, description)); return choice; })),
				(!options.length || allowOther !== false || multiSelect) && el('div', { class: 'row' }, free, el('button', { class: 'primary', onclick: done }, 'Answer'))));
			doing('Waiting for you');
		},
		answered(message) { asks.querySelector(`[data-id="${CSS.escape(message.id)}"]`)?.remove(); doing('Working'); },
		error(message) { finishReply(); const limit = /\b(402|429)\b|limit|quota/i.test(message.text); place(el('div', { class: 'problem', role: 'alert' }, el('span', {}, message.text), el('div', { class: 'row' }, limit && el('button', { class: 'primary', onclick: () => act.openExternal('https://pipilot.dev/pricing') }, 'See plans'), lastPrompt && el('button', { onclick: () => setText(lastPrompt.text) }, 'Edit and try again')))); },
		notice(message) { place(el('div', { class: 'notice' }, message.text)); },
		end(message) {
			finishReply(); endGroup();
			for (const call of calls.values()) call.finish({ text: '' });
			calls.clear();
			asks.replaceChildren();
			if (!turn) return;
			const words = [...turn.querySelectorAll('.reply')];
			const text = words.length ? said.get(words.at(-1)) ?? words.at(-1).innerText : '';
			const planned = lastPrompt?.mode === 'plan' && words.length > 0;
			if (planned) turn.append(el('div', { class: 'build' }, el('button', { class: 'primary', onclick: event => { event.target.closest('.build').remove(); setMode('agent'); send('Build this plan.'); } }, icon('bolt'), 'Build this plan'), el('span', {}, 'or reply to change it')));
			turn.append(el('div', { class: 'tools' }, el('span', {}, `Worked for ${seconds(message.ms)}`), text && tool('copy', 'Copy reply', () => act.copy(text))));
			if (!drawing) follow();
		},
	};
	// The Markdown each reply was drawn from, for Copy.
	const said = new WeakMap();
	const drawn = draw;
	draw = target => { said.set(target.node, target.text); drawn(target); };
	const tool = (glyph, label, onclick) => { const button = el('button', { title: label, 'aria-label': label, onclick: () => { onclick(); if (glyph === 'copy') { button.replaceChildren(icon('check', 15)); setTimeout(() => button.replaceChildren(icon('copy', 15)), 1300); } } }, icon(glyph, 15)); return button; };

	// ---- The start screen --------------------------------------------------------------------------------------------
	let welcome;
	function home() {
		const signedIn = state.hasFolder && state.trusted && state.signedIn;
		const empty = !thread.querySelector('.turn');
		app.classList.toggle('home', empty);
		app.classList.toggle('locked', !signedIn);
		dock.classList.toggle('off', !signedIn);
		title.textContent = empty ? 'New chat' : state.title ?? lastPrompt?.text ?? 'Chat';
		welcome?.remove();
		welcome = undefined;
		if (!empty) return;
		const primary = (label, onclick) => el('button', { class: 'primary big', onclick }, label);
		let parts;
		if (!state.hasFolder) parts = [el('h1', {}, 'Open a project to take off'), el('p', {}, 'PiPilot builds in the folder you open. An empty one is fine.'), primary('Open folder', () => command('workbench.action.files.openFolder'))];
		else if (!state.trusted) parts = [el('h1', {}, 'Do you trust this folder?'), el('p', {}, 'PiPilot runs code from your project to build and preview it. Continue if you made it or know who did.'), primary('Choose trust', () => command('workbench.trust.manage'))];
		else if (state.signInUrl) parts = [el('h1', {}, 'Finish in your browser'), el('p', {}, 'This page continues by itself once you have signed in.'), el('div', { class: 'row' }, primary('Open again', () => act.openExternal(state.signInUrl)), el('button', { class: 'big', onclick: event => { act.copy(state.signInUrl); event.target.textContent = 'Link copied'; } }, 'Copy link'))];
		else if (state.signedIn === false) parts = [el('h1', {}, 'Welcome aboard'), el('p', {}, 'Sign in with your PiPilot account. Your plan and projects come with it, and new accounts are free.'), primary('Sign in', () => post({ type: 'signIn' }))];
		else if (state.signedIn === undefined) parts = [el('p', { class: 'connecting' }, 'Connecting')];
		else {
			const starters = [['phone', 'Open the preview and test it', 'Open the preview and test the main screen like a first-time user. Fix what is broken.'], ['search', 'Explain this project', 'Explain how this project is put together and where to start.'], ['map', 'Plan a feature', '', 'plan']];
			parts = [el('h1', {}, 'What are we building?'),
				el('div', { class: 'starters' }, ...starters.map(([glyph, label, text, mode]) => el('button', { onclick: () => { setMode(mode ?? 'agent'); setText(text); } }, icon(glyph), label))),
				state.sessions.length > 0 && el('div', { class: 'recent' }, el('h2', {}, 'Pick up where you left off'), ...state.sessions.slice(0, inTab ? 4 : 3).map(chatRow))];
		}
		welcome = el('div', { class: 'welcome' }, el('img', { src: document.body.dataset.logo, alt: '' }), ...parts);
		thread.append(welcome);
	}
	const ago = time => { const minutes = Math.round((Date.now() - time) / 60_000); return minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.round(minutes / 60)}h` : minutes < 43_200 ? `${Math.round(minutes / 1440)}d` : new Date(time).toLocaleDateString(); };
	const chatRow = row => el('button', { class: 'chat', onclick: () => { drawer.hidden = true; post({ type: 'open', id: row.id }); } }, el('span', { class: 'detail' }, row.title), el('time', {}, ago(row.updatedAt)));
	function showHistory() {
		const list = el('div', { class: 'list' });
		const fill = query => list.replaceChildren(...state.sessions.filter(row => row.title.toLowerCase().includes(query.toLowerCase())).map(chatRow));
		const search = el('input', { type: 'search', placeholder: 'Search chats', 'aria-label': 'Search chats', oninput: () => fill(search.value) });
		drawer.replaceChildren(el('div', { class: 'head' }, el('h2', {}, 'Chats in this project'), el('button', { class: 'round', 'aria-label': 'Close', onclick: () => { drawer.hidden = true; } }, icon('close'))), search, state.sessions.length ? list : el('p', {}, 'Your chats will be kept here.'));
		fill('');
		drawer.hidden = false;
		search.focus();
	}

	// ---- Menus -------------------------------------------------------------------------------------------------------
	let menuFor, items = [], picked = 0;
	const row = (glyph, label, hint, onclick, current) => ({ glyph, label, hint, onclick, current });
	function openMenu(anchor, rows, heading) {
		if (!menu.hidden && menuFor === anchor && anchor !== box) { closeMenu(); return; }
		menuFor = anchor; items = rows; picked = Math.max(0, rows.findIndex(({ current }) => current));
		if (!rows.length) { closeMenu(); return; }
		menu.replaceChildren(...heading ? [el('h2', {}, heading)] : [], ...rows.map((entry, index) => el('button', { role: 'menuitem', class: index === picked ? 'on' : undefined, onmousemove: () => pick(index), onmousedown: event => event.preventDefault(), onclick: () => { closeMenu(); entry.onclick(); } }, icon(entry.glyph), el('span', { class: 'label' }, entry.label), entry.hint && el('span', { class: 'hint' }, entry.hint), entry.current && icon('check', 15))));
		menu.hidden = false;
		const [spot, card] = [anchor.getBoundingClientRect(), composer.getBoundingClientRect()];
		menu.classList.toggle('wide', anchor === box);
		menu.style.left = `${anchor === box ? card.left : Math.max(card.left, Math.min(spot.left, innerWidth - menu.offsetWidth - 12))}px`;
		menu.style.width = anchor === box ? `${card.width}px` : '';
		const above = (anchor === box ? card.top : spot.top) - 8;
		const below = (anchor === box ? card.bottom : spot.bottom) + 8;
		const up = above > menu.offsetHeight + 8;
		menu.style.top = `${up ? above - menu.offsetHeight : Math.min(below, innerHeight - menu.offsetHeight - 8)}px`;
	}
	function closeMenu() { menu.hidden = true; menuFor = undefined; }
	function pick(index) { const rows = menu.querySelectorAll('button'); rows[picked]?.classList.remove('on'); picked = (index + rows.length) % rows.length; rows[picked].classList.add('on'); rows[picked].scrollIntoView({ block: 'nearest' }); }
	addEventListener('pointerdown', event => { if (!menu.hidden && !menu.contains(event.target) && !menuFor?.contains(event.target)) closeMenu(); });
	addEventListener('blur', closeMenu);
	const modeMenu = () => Object.entries(MODE).map(([id, [label, hint, glyph]]) => row(glyph, label, hint, () => { setMode(id); box.focus(); }, state.mode === id));
	const tierMenu = () => state.tiers.map(id => row(TIER[id]?.[2] ?? 'spark', TIER[id]?.[0] ?? id, TIER[id]?.[1], () => { state.tier = id; post({ type: 'tier', value: id }); pills(); box.focus(); }, state.tier === id));
	const autoMenu = () => [row('shield', 'Ask first', 'You approve each edit and command', () => post({ type: 'autoApprove', value: false }), !state.auto), row('bolt', 'Run freely', 'PiPilot works without stopping to ask', () => post({ type: 'autoApprove', value: true }), state.auto)];
	const addMenu = () => [row('image', 'Image', 'Or paste one', () => post({ type: 'pickImages' })), row('at', 'File or folder', 'Or type @', () => { insert('@'); }), row('code', 'Selected code', '', () => post({ type: 'addSelection' })), row('phone', 'Open a preview', '', () => command('pipilot.preview')), row('computer', 'Computer use', state.computer ? 'On: click to turn off' : 'Off: let PiPilot use other apps', () => post({ type: 'computerUse', value: !state.computer }), state.computer)];
	const slashMenu = query => [
		row('plus', '/new', 'Start a new chat', () => { setText(''); command('pipilot.newChat'); }),
		row('map', '/plan', 'Plan before building', () => { setText(''); setMode('plan'); }),
		row('question', '/ask', 'Ask without changing anything', () => { setText(''); setMode('ask'); }),
		row('search', '/review', 'Review my changes for bugs', () => setText('Review the uncommitted changes in this project for bugs, security problems and anything unfinished. List what you find, most serious first.')),
		row('check', '/test', 'Write and run tests', () => setText('Write tests for the code I changed most recently, run them, and fix what fails.')),
		row('phone', '/preview', 'Open the app in a tab', () => { setText(''); command('pipilot.preview'); }),
		row('clock', '/history', 'Earlier chats', () => { setText(''); post({ type: 'sessions' }); showHistory(); }),
		row(inTab ? 'side' : 'tab', inTab ? '/side' : '/tab', inTab ? 'Move the chat to the side panel' : 'Open the chat as an editor tab', () => { setText(''); command(inTab ? 'pipilot.openInSide' : 'pipilot.openInTab'); }),
		...state.skills.map(({ name, description }) => row('spark', `/${name}`, description, () => setText(`/${name} `))),
	].filter(({ label }) => label.slice(1).toLowerCase().includes(query.toLowerCase())).slice(0, 10);

	// ---- The composer ------------------------------------------------------------------------------------------------
	const ready = () => box.value.trim() || state.images.length;
	function buttons() {
		const stop = state.busy && !ready();
		sendButton.disabled = !state.busy && !ready();
		sendButton.classList.toggle('stop', stop);
		const label = stop ? 'Stop' : state.busy ? 'Send next' : 'Send';
		sendButton.title = label; sendButton.setAttribute('aria-label', label);
		sendButton.replaceChildren(stop ? el('i') : icon('up', 18));
	}
	function pills() {
		const [mode, , glyph, hint] = MODE[state.mode];
		modePill.replaceChildren(icon(glyph), mode, icon('chevron', 12));
		modePill.dataset.mode = state.mode;
		tierPill.replaceChildren(TIER[state.tier]?.[0] ?? state.tier ?? '', icon('chevron', 12));
		autoPill.replaceChildren(icon(state.auto ? 'bolt' : 'shield'), el('span', {}, state.auto ? 'Runs freely' : 'Asks first'));
		autoPill.hidden = state.mode !== 'agent';
		autoPill.classList.toggle('hot', state.auto);
		autoPill.title = state.auto ? 'PiPilot edits and runs commands without asking' : 'PiPilot asks before it edits or runs commands';
		box.placeholder = state.busy ? 'Add a follow-up' : innerWidth < 430 ? hint : `${hint}  ·  @ files  / commands`;
	}
	function setMode(mode) { state.mode = MODE[mode] ? mode : 'agent'; pills(); draft(); }
	let saving;
	function draft() { clearTimeout(saving); saving = setTimeout(() => post({ type: 'draft', text: box.value, mode: state.mode }), 250); }
	function resize() { box.style.height = 'auto'; box.style.height = `${box.scrollHeight}px`; buttons(); }
	function setText(text) { box.value = text; resize(); draft(); box.focus(); box.setSelectionRange(text.length, text.length); }
	function insert(text) { box.setRangeText(text, box.selectionStart, box.selectionEnd, 'end'); box.focus(); resize(); suggest(); }
	/** The @word or /word being typed. */
	function typing() { const before = box.value.slice(0, box.selectionStart); return /(?:^|\s)(@)([\w./-]*)$/.exec(before) ?? /^(\/)([\w-]*)$/.exec(before); }
	function suggest() {
		const match = typing();
		if (!match) { if (menuFor === box) closeMenu(); return; }
		if (match[1] === '/') openMenu(box, slashMenu(match[2]), 'Commands');
		else post({ type: 'files', query: match[2] });
	}
	function send(text) { post({ type: 'prompt', text, mode: state.mode, images: state.images.map(({ type, data }) => ({ type, data })) }); }
	function submit() {
		if (!ready()) return;
		closeMenu();
		send(box.value.trim() || 'Look at this image.');
		box.value = ''; state.images = [];
		clearTimeout(saving);
		showPictures(); resize();
		pinned = true;
	}
	box.addEventListener('input', () => { resize(); suggest(); draft(); });
	box.addEventListener('click', suggest);
	box.addEventListener('keydown', event => {
		if (event.isComposing) return;
		if (!menu.hidden && menuFor === box) {
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); pick(picked + (event.key === 'ArrowDown' ? 1 : -1)); return; }
			if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); const entry = items[picked]; closeMenu(); entry.onclick(); return; }
		}
		if (event.key === 'Tab' && event.shiftKey) { event.preventDefault(); const modes = Object.keys(MODE); setMode(modes[(modes.indexOf(state.mode) + 1) % modes.length]); return; }
		if (event.key !== 'Enter' || event.shiftKey) return;
		event.preventDefault();
		// Enter on an empty box answers what PiPilot is asking.
		const allow = !ready() && asks.querySelector('.ask:not(.question) .primary');
		if (allow) allow.click(); else submit();
	});
	addEventListener('keydown', event => { if (event.key !== 'Escape') return; if (!menu.hidden) closeMenu(); else if (!drawer.hidden) drawer.hidden = true; });
	composer.addEventListener('click', event => { if (event.target === composer || event.target.classList.contains('bar')) box.focus(); });

	// Images are made small enough for the model before they leave the page.
	function addImage(url) {
		if (state.images.length >= 5) return;
		const picture = new Image();
		picture.onload = () => {
			const scale = Math.min(1, 1568 / Math.max(picture.width, picture.height));
			const canvas = el('canvas');
			canvas.width = Math.round(picture.width * scale); canvas.height = Math.round(picture.height * scale);
			const pen = canvas.getContext('2d');
			pen.fillStyle = '#fff'; pen.fillRect(0, 0, canvas.width, canvas.height);
			pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
			state.images.push({ type: 'image/jpeg', data: canvas.toDataURL('image/jpeg', 0.86).split(',')[1] });
			showPictures(); buttons(); box.focus();
		};
		picture.src = url;
	}
	function showPictures() {
		pictures.hidden = !state.images.length;
		pictures.replaceChildren(...state.images.map((image, index) => el('div', {}, el('img', { src: `data:${image.type};base64,${image.data}`, alt: 'Attached image' }), el('button', { 'aria-label': 'Remove image', onclick: () => { state.images.splice(index, 1); showPictures(); buttons(); } }, icon('close', 12)))));
	}
	function takeFiles(list) { let taken = false; for (const file of list) if (file.type.startsWith('image/')) { taken = true; const reader = new FileReader(); reader.onload = () => addImage(reader.result); reader.readAsDataURL(file); } return taken; }
	box.addEventListener('paste', event => { if (takeFiles(event.clipboardData.files)) event.preventDefault(); });
	app.addEventListener('dragover', event => { event.preventDefault(); composer.classList.add('drop'); });
	app.addEventListener('dragleave', () => composer.classList.remove('drop'));
	app.addEventListener('drop', event => { event.preventDefault(); composer.classList.remove('drop'); takeFiles(event.dataTransfer.files); });

	function showUsage() {
		foot.replaceChildren(el('button', { class: 'place', title: 'Open another folder', onclick: () => command('workbench.action.files.openFolder') }, icon('folder', 14), state.folder ?? ''));
		const usage = state.usage;
		if (!usage) return;
		const { premiumUsed, premiumLimit, standardUsed, standardLimit } = usage;
		let text, part = 1;
		if (premiumLimit === undefined) text = `${premiumUsed + standardUsed} prompts today`;
		else if (premiumLimit < 0) text = 'Unlimited prompts';
		else if (premiumUsed < premiumLimit) { part = 1 - premiumUsed / premiumLimit; text = `${premiumLimit - premiumUsed} of ${premiumLimit} premium prompts left`; }
		else if (standardLimit < 0) text = 'Premium used up, standard unlimited';
		else { part = Math.max(0, 1 - standardUsed / standardLimit); text = part ? `${standardLimit - standardUsed} standard prompts left` : 'No prompts left today'; }
		const ring = icon('spark', 14);
		ring.setAttribute('class', 'ring'); ring.setAttribute('stroke-width', '2');
		ring.innerHTML = '<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="6" pathLength="100" transform="rotate(-90 8 8)"/>';
		ring.lastChild.setAttribute('stroke-dasharray', `${Math.round(part * 100)} 100`);
		foot.append(el('button', { class: 'usage', title: 'Resets at midnight UTC. See plans', onclick: () => act.openExternal('https://pipilot.dev/pricing') }, ring, text, usage.plan && el('b', {}, usage.plan)));
	}

	// ---- Messages from the extension ---------------------------------------------------------------------------------
	const waits = message => el('div', { class: 'wait', 'data-id': message.id }, icon('clock', 14), el('span', { class: 'grow' }, message.text), el('button', { class: 'round', 'aria-label': 'Remove this message', title: 'Remove', onclick: () => post({ type: 'unqueue', id: message.id }) }, icon('close', 14)));
	const unwait = message => { queue.querySelector(`[data-id="${CSS.escape(message.id)}"]`)?.remove(); queue.hidden = !queue.children.length; };
	const on = {
		init(message) { Object.assign(state, { hasFolder: message.hasFolder, trusted: message.trusted, folder: message.folder }); state.mode = MODE[message.draft?.mode] ? message.draft.mode : 'agent'; if (message.draft?.text) { box.value = message.draft.text; resize(); } pills(); showUsage(); home(); },
		story(message) {
			drawing = true;
			thread.replaceChildren(); asks.replaceChildren(); calls.clear();
			turn = reply = group = lastPrompt = undefined;
			todos.hidden = true;
			if (message.reset) changed.hidden = true;
			state.busy = message.busy;
			for (const event of message.events) draws[event.type]?.(event);
			// A saved chat has no end marks: its last calls are over.
			if (!message.busy) { finishReply(); for (const call of calls.values()) call.finish({ text: '' }); calls.clear(); }
			drawing = false;
			queue.replaceChildren(...message.queued.map(waits)); queue.hidden = !message.queued.length;
			setBusy(message.busy, message.since);
			home(); pinned = true; if (app.classList.contains('home')) log.scrollTop = 0; else follow();
			if (inTab || message.reset) box.focus();
		},
		title(message) { state.title = message.title; home(); },
		account(message) { state.signedIn = message.signedIn; state.signInUrl = undefined; state.tiers = message.tiers; state.tier = message.tier; pills(); if (message.error) draws.error({ text: message.error }); home(); },
		trusted() { state.trusted = true; home(); },
		signInUrl(message) { state.signInUrl = message.url; home(); },
		usage(message) { state.usage = message.usage; showUsage(); },
		skills(message) { state.skills = message.skills; },
		sessions(message) { state.sessions = message.sessions; if (!drawer.hidden) showHistory(); if (!thread.querySelector('.turn')) home(); },
		showHistory,
		computerUse(message) { state.computer = message.value; },
		autoApprove(message) { state.auto = message.value; pills(); },
		files(message) {
			const match = typing();
			if (match?.[1] !== '@' || match[2] !== message.query) return;
			openMenu(box, message.files.map(file => row(file.endsWith('/') ? 'folder' : 'file', base(file), file.replace(/\/$/, '').split('/').slice(0, -1).join('/'), () => { const end = box.selectionStart; box.setRangeText(`@${file} `, end - match[2].length - 1, end, 'end'); box.focus(); resize(); draft(); })), 'Files and folders');
		},
		image(message) { addImage(message.url); },
		changes(message) {
			const { files } = message;
			changed.hidden = !files.length;
			const button = (label, type, name) => el('button', { class: name, onclick: event => { event.preventDefault(); post({ type }); } }, label);
			changed.replaceChildren(
				el('summary', {}, icon('right', 14), el('span', { class: 'grow' }, `${plural(files.length, 'file')} changed`), button('Undo', 'undoChanges'), button('Review', 'reviewAll'), button('Keep', 'keepChanges', 'keep')),
				el('div', { class: 'list' }, ...files.map(file => el('div', { class: 'file' }, el('button', { class: 'name', title: `Review ${file.path}`, onclick: () => post({ type: 'reviewFile', path: file.path }) }, icon('file', 14), base(file.path), el('span', {}, file.path.split('/').slice(0, -1).join('/'))), el('em', {}, { A: 'new', D: 'deleted' }[file.status] ?? ''), el('button', { class: 'round', 'aria-label': `Undo ${file.path}`, title: 'Undo this file', onclick: () => post({ type: 'undoChanges', path: file.path }) }, icon('undo', 14))))));
		},
		queued(message) { queue.append(waits(message)); queue.hidden = false; },
		unqueued: unwait,
		delivered: unwait,
		returned(message) { if (message.all) { queue.replaceChildren(); queue.hidden = true; } setText([...message.texts, box.value].filter(Boolean).join('\n')); },
		busy(message) { setBusy(message.busy, message.since); pills(); },
		quote(message) { setText([box.value, message.text].filter(Boolean).join('\n')); },
	};
	addEventListener('message', ({ data }) => {
		if (Object.hasOwn(on, data?.type)) on[data.type](data);
		else if (Object.hasOwn(draws, data?.type)) { draws[data.type](data); if (state.busy) { thread.append(now); follow(); } }
	});
	pills(); resize(); home();
	post({ type: 'ready' });
})();
