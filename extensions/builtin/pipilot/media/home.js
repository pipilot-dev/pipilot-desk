// The Welcome tab, drawn from what ../home.js says. The message being written lives in the page and survives each redraw.
'use strict';
(() => {
	const host = acquireVsCodeApi();
	const say = (type, more = {}) => host.postMessage({ type, ...more });
	const logo = document.body.dataset.logo;
	let redraw;
	let state, step = 0, lesson = 0, gate = false, failed = '', busy = false;
	const kept = host.getState() ?? {};
	const draft = { text: kept.text ?? '', name: '', named: false, parent: undefined, existing: undefined, pictures: [] };
	const keep = () => host.setState({ text: draft.text });
	const button = (kind, label, onclick, glyph, more = {}) => el('button', { type: 'button', class: kind, onclick, ...more }, glyph && icon(glyph, 17), el('span', {}, label));
	const keys = text => (state.mac ? text.replace('Ctrl', '⌘').replace('Alt', '⌥').replace('Shift', '⇧') : text).split('+').join(state.mac ? ' ' : ' + ');
	const go = view => { failed = ''; gate = false; state.view = view; if (view === 'news') state.seen = state.news[0].id; say('view', { view }); draw(); scrollTo(0, 0); };
	const signedIn = () => state.account?.signedIn === true;
	const model = () => state.models.list.find(({ id }) => id === state.models.chosen);
	/** Kilo's free model answers without an account and without a key. */
	const kilo = () => state.models.list.find(({ provider }) => provider === 'kilo');

	// ---- Start -------------------------------------------------------------------------------------------------------
	const IDEAS = {
		'Mobile app': 'A mobile app for iPhone and Android that ',
		Website: 'A website for my business that shows ',
		'Online shop': 'An online shop that sells ',
		Dashboard: 'A dashboard that shows ',
		'AI assistant': 'An AI chat assistant that helps people ',
		Game: 'A browser game where ',
		API: 'A backend API that ',
	};
	const FILLER = /^(a|an|the|me|my|i|we|us|to|for|of|and|or|in|on|with|that|this|is|are|it|please|can|could|you|want|need|would|like|lets?|build|create|make|made|write|develop|design|generate|help|new|simple|modern|beautiful|nice|good|full|some|where|which|who|app|application|website|site|bro|hey|hi)$/;
	/** A folder name from what the person asks for: its first words that say something. */
	function nameOf(text) {
		const words = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split('\n')[0].replace(/['’]/g, '').match(/[\p{L}\p{N}]+/gu) ?? [];
		const telling = words.filter(word => !FILLER.test(word));
		return (telling.length ? telling : words).slice(0, 3).join('-').slice(0, 40) || 'my-app';
	}
	const tidy = folder => folder.startsWith(state.home) ? `~${folder.slice(state.home.length)}` : folder;

	const words = el('textarea', { 'aria-label': 'What do you want to build?', maxlength: '20000', oninput: () => { draft.text = words.value; keep(); grow(); if (!draft.named) name.value = nameOf(draft.text); ready(); }, onkeydown: event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit(); } }, onpaste: event => take([...event.clipboardData.files], event) });
	words.value = draft.text;
	const name = el('input', { 'aria-label': 'Name of the new folder', spellcheck: 'false', maxlength: '80', oninput: () => { draft.named = !!name.value.trim(); draft.name = name.value; }, onkeydown: event => { if (event.key === 'Enter') submit(); } });
	name.value = nameOf(draft.text);
	const build = el('button', { type: 'button', class: 'flame', onclick: () => submit() });
	const chooser = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: () => { take([...chooser.files]); chooser.value = ''; } });
	const pictures = el('div', { class: 'pictures', hidden: true });
	const where = el('div', { class: 'where' });
	const gateBar = el('div', { class: 'gate', hidden: true, role: 'alert' });
	const modelButton = el('button', { type: 'button', class: 'bare', title: 'Choose the model', onclick: () => go('models') });
	const box = el('div', { class: 'box', ondragover: event => { if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); box.classList.add('over'); } }, ondragleave: () => box.classList.remove('over'), ondrop: event => { box.classList.remove('over'); take([...event.dataTransfer.files], event); } },
		words, pictures, el('div', { class: 'tools' }, chooser, el('button', { type: 'button', class: 'bare', title: 'Add a picture, such as a sketch or a screenshot', onclick: () => chooser.click() }, icon('clip', 17), 'Add a picture'), modelButton, build), where, gateBar);
	const drawModel = () => modelButton.replaceChildren(icon('spark', 16), el('span', {}, model()?.label ?? 'PiPilot'));
	const grow = () => { words.style.height = 'auto'; words.style.height = `${words.scrollHeight + 2}px`; };
	const ready = () => { build.disabled = busy || !draft.text.trim(); };

	/** Pictures go along no larger than a model looks at them. */
	async function take(files, event) {
		const images = files.filter(({ type }) => type.startsWith('image/'));
		if (!images.length) return;
		event?.preventDefault();
		for (const file of images.slice(0, 6 - draft.pictures.length)) {
			try {
				const picture = await createImageBitmap(file);
				const scale = Math.min(1, 1568 / Math.max(picture.width, picture.height));
				const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(picture.width * scale)), height: Math.max(1, Math.round(picture.height * scale)) });
				const context = canvas.getContext('2d');
				context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
				context.drawImage(picture, 0, 0, canvas.width, canvas.height);
				draft.pictures.push(canvas.toDataURL('image/jpeg', 0.86));
			} catch { failed = `${file.name} could not be read as a picture.`; draw(); }
		}
		drawPictures();
	}
	function drawPictures() {
		pictures.hidden = !draft.pictures.length;
		pictures.replaceChildren(...draft.pictures.map((src, index) => el('button', { type: 'button', title: 'Remove this picture', 'aria-label': 'Remove this picture', onclick: () => { draft.pictures.splice(index, 1); drawPictures(); } }, el('img', { src, alt: '' }), icon('close', 16))));
	}
	function submit(free, own) {
		if (busy || !draft.text.trim()) return;
		// The account is asked for before the project opens, so the first message does not end in a sign-in.
		if (!free && !own && !model() && state.account && !signedIn()) { gate = true; drawGate(); return; }
		failed = '';
		const message = { text: draft.text, images: draft.pictures.map(src => ({ type: 'image/jpeg', data: src.split(',')[1] })), free: free === true, own };
		if (state.folder && !draft.elsewhere) { say('ask', message); clear(); return; }
		busy = true; drawBuild();
		say('build', { ...message, parent: draft.parent ?? state.parent, name: name.value.trim() || nameOf(draft.text), existing: draft.existing?.path });
	}
	function clear() { draft.text = words.value = ''; draft.named = false; name.value = nameOf(''); draft.pictures = []; gate = false; keep(); draw(); }
	function drawBuild() { const here = state.folder && !draft.elsewhere; build.replaceChildren(el('span', {}, busy ? 'Opening your project' : here ? 'Send' : 'Start building'), icon('up', 17)); build.setAttribute('aria-label', here ? 'Send' : 'Start building'); ready(); }
	function drawWhere() {
		const link = (label, onclick) => el('button', { type: 'button', class: 'bare', onclick }, label);
		if (state.folder && !draft.elsewhere) where.replaceChildren(icon('folder', 16), el('span', { class: 'path' }, `Works in ${state.folder.name}`), el('span', { class: 'push' }), link('Start a new project instead', () => { draft.elsewhere = true; draw(); }));
		else if (draft.existing) where.replaceChildren(icon('folder', 16), el('span', { class: 'path', title: draft.existing.path }, `Builds in ${tidy(draft.existing.path)}`), el('span', { class: 'push' }), link('Change', () => say('pickExisting')), link('Make a new folder', () => { draft.existing = undefined; draw(); }));
		else where.replaceChildren(icon('folder', 16), 'New folder', name, 'in', el('button', { type: 'button', class: 'bare path', title: `${draft.parent ?? state.parent}. Press to change it.`, onclick: () => say('pickParent') }, el('span', {}, tidy(draft.parent ?? state.parent)), icon('chevron', 14)), el('span', { class: 'push' }), link('Use a folder I have', () => say('pickExisting')));
	}
	function drawGate() {
		gateBar.hidden = !gate;
		if (!gate) return;
		const waiting = state.signingIn;
		gateBar.replaceChildren(el('p', {}, waiting ? 'Finish signing in in your browser. Building starts here after that.' : state.account?.error ? `Signing in did not work: ${state.account.error}` : 'Sign in and PiPilot starts building. Or go on without an account: free models are slower, and may train on what you send.'), ...waiting ? links(waiting) : [button('flame', 'Sign in', () => say('signIn'))], kilo() && button('ghost', 'Use Kilo, free', () => { gate = false; submit(false, kilo().id); }, 'bolt', { title: 'Free models through Kilo, without an account or a key' }), button('ghost', 'Use Free AI', () => { gate = false; submit(true); }, 'globe', { title: 'Builds with Duck.ai in the browser tab, without an account' }));
	}
	const links = ({ url }) => url ? [button('flame', 'Open again', () => say('openLink', { url })), button('ghost', 'Copy link', event => { say('copyLink', { url }); event.currentTarget.lastChild.textContent = 'Link copied'; })] : [];

	function start() {
		drawBuild(); drawModel(); drawWhere(); drawGate(); drawPictures();
		words.placeholder = state.folder && !draft.elsewhere ? 'Ask for a change, a new screen or a fix' : 'A booking app for my barber shop, where clients pick a time and get a reminder';
		const done = state.tried.length, all = LESSONS.length;
		const actions = [['folder', 'Open a folder', 'workbench.action.files.openFolder', ''], ['branch', 'Clone from Git', 'git.clone', ''], ['bolt', 'Chat with Free AI', 'pipilot.freeAi', 'Ctrl+Alt+I'], ['globe', 'Open the browser', 'pipilot.browser', 'Ctrl+Alt+B']];
		return [
			el('div', { class: 'ask' },
				el('h1', {}, state.folder && !draft.elsewhere ? `What is next for ${state.folder.name}?` : 'What do you want to build?'),
				failed && el('div', { class: 'failed', role: 'alert' }, failed), box,
				(!state.folder || draft.elsewhere) && el('div', { class: 'ideas' }, ...Object.entries(IDEAS).map(([label, text]) => el('button', { type: 'button', onclick: () => { words.value = text; words.dispatchEvent(new Event('input')); words.focus(); words.setSelectionRange(text.length, text.length); } }, label)))),
			el('div', { class: 'below' },
				el('section', { class: 'list' }, el('h3', {}, state.recent.length ? 'Your projects' : 'Your projects show here'), ...state.recent.length ? state.recent.map(({ name, path, where }) => el('button', { type: 'button', title: path, onclick: event => say('openRecent', { path, newWindow: event.ctrlKey || event.metaKey }) }, icon('folder', 17), el('b', {}, name), el('small', {}, el('bdi', {}, where)))) : [el('p', {}, 'Start one above, or open a folder you have.')]),
				el('section', { class: 'list' }, el('h3', {}, 'Or begin here'), ...actions.map(([glyph, label, command, key]) => el('button', { type: 'button', onclick: () => say('command', { command }) }, icon(glyph, 17), el('span', {}, label), key && el('kbd', {}, keys(key)))),
					el('button', { type: 'button', class: 'more', onclick: () => go('tour') }, el('h3', {}, done >= all ? 'You know your way around' : done ? 'Go on with the tour' : 'Take the tour'), el('p', {}, `${done} of ${all} tried`), icon('right', 17), el('div', { class: 'meter' }, el('i', { style: `width:${done / all * 100}%` }))))),
			el('div', { class: 'foot' }, el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: state.onStart, onchange: event => say('onStart', { value: event.target.checked }) }), 'Show this page when no folder is open')),
		];
	}

	// ---- Setting up --------------------------------------------------------------------------------------------------
	const choice = (on, onclick, ...parts) => el('button', { type: 'button', class: 'card', role: 'radio', 'aria-checked': String(on), onclick }, ...parts);
	const LOOKS = { 'PiPilot Dark': ['Dark', '#161514', '#0f0e0d', '#1d1b19', '#57504a'], 'PiPilot Light': ['Light', '#fdfbf8', '#ebe5dd', '#f6f1ea', '#c4b9ad'], 'Default High Contrast': ['High contrast', '#000', '#6fc3df', '#000', '#fff'] };
	const STEPS = {
		account: () => ({
			title: 'Welcome to PiPilot', text: 'Describe what you want, and PiPilot writes it, runs it and tests it beside you. Sign in to bring your plan and projects.',
			body: signedIn() ? el('p', { class: 'row' }, el('span', { class: 'tick done' }, icon('check', 14)), 'You are signed in.') : state.signingIn ? el('div', { class: 'row' }, el('p', {}, 'Finish in your browser. This page goes on by itself.'), ...links(state.signingIn)) : el('div', { class: 'row' }, button('flame', 'Sign in or create an account', () => say('signIn')), state.account?.error && el('p', { role: 'alert' }, state.account.error)),
			next: signedIn() ? 'Continue' : 'Not now',
		}),
		look: () => ({
			title: 'Choose your look', text: 'You can change it at any time, and add thousands of themes from the marketplace.',
			body: el('div', { class: 'cards', role: 'radiogroup', 'aria-label': 'Theme' }, ...Object.entries(LOOKS).map(([value, [label, a, b, c, d]]) => choice(state.theme === value, () => say('theme', { value }), el('div', { class: 'look', style: `--a:${a};--b:${b};--c:${c};--d:${d}`, 'aria-hidden': 'true' }, el('i'), el('i'), el('span'), el('i')), el('h3', {}, label)))),
		}),
		way: () => ({
			title: 'How should PiPilot work?', text: 'This is about the agent. Switch it whenever you like, with the shield or the bolt in the message box.',
			body: el('div', { class: 'cards', role: 'radiogroup', 'aria-label': 'How PiPilot works' },
				choice(!state.freely, () => { state.freely = false; say('freely', { value: false }); draw(); }, icon('shield', 22), el('h3', {}, 'Ask me first'), el('p', {}, 'You see each edit and command, and allow it. Good to begin with.')),
				choice(state.freely, () => { state.freely = true; say('freely', { value: true }); draw(); }, icon('bolt', 22), el('h3', {}, 'Run freely'), el('p', {}, 'PiPilot edits files and runs commands without stopping. You can undo each file afterwards.'))),
		}),
		bring: () => ({
			title: 'Feel at home', text: 'Bring your font, tabs, formatting and other editing settings from the editor you used before. Nothing changes there.',
			body: state.imported ? el('p', { class: 'row' }, el('span', { class: 'tick done' }, icon('check', 14)), `${state.imported.count} ${state.imported.count === 1 ? 'setting' : 'settings'} came along from ${state.imported.name}.`) : el('div', { class: 'cards' }, ...state.editors.map(({ name, count }) => el('button', { type: 'button', class: 'card', onclick: () => say('bring', { name }) }, icon('code', 22), el('h3', {}, `Bring from ${name}`), el('p', {}, `${count} ${count === 1 ? 'setting' : 'settings'}`)))),
			next: state.imported ? 'Continue' : 'Not now',
		}),
	};
	function setup() {
		const order = ['account', 'look', 'way', ...state.editors.length || state.imported ? ['bring'] : []];
		step = Math.min(step, order.length - 1);
		const { title, text, body, next = 'Continue' } = STEPS[order[step]]();
		const last = step === order.length - 1;
		const move = to => { step = to; draw(); document.querySelector('h1')?.focus(); };
		return [el('div', { class: 'setup' }, el('div', { class: 'steps', role: 'img', 'aria-label': `Step ${step + 1} of ${order.length}` }, ...order.map((_, index) => el('i', { class: index <= step && 'on' }))), el('h1', { tabindex: '-1', style: 'outline:none' }, title), el('p', { class: 'lead' }, text), body,
			el('div', { class: 'go' }, step > 0 && button('ghost', 'Back', () => move(step - 1), 'left'), button(next === 'Not now' && !step ? 'ghost' : 'flame', last ? 'Start building' : next, () => last ? (step = 0, say('setUpDone')) : move(step + 1)), !last && button('bare', 'Skip the set-up', () => { step = 0; say('setUpDone'); })))];
	}

	// ---- The tour ----------------------------------------------------------------------------------------------------
	const bar = (x, y, w, kind = 't', h = 7) => `<rect class="${kind}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}"/>`;
	const frame = inner => `<rect class="w" x="20" y="10" width="600" height="300" rx="14"/><circle class="e" cx="40" cy="28" r="5"/>${bar(56, 25, 60)}<path d="M20 46h600" stroke="var(--line)"/>${inner}`;
	const code = (x, y, widths) => widths.map((w, i) => bar(x + (i % 3) * 12, y + i * 17, w, i % 4 === 1 ? 'e' : 't', 6)).join('');
	const cursor = (x, y) => `<path class="rise r4" d="M${x} ${y}l4 26 7-9 11 1z" fill="var(--text)" stroke="var(--page)" stroke-width="2"/>`;
	const LESSONS = [
		{ id: 'agent', title: 'Ask the agent', text: 'Say what you want in plain words. PiPilot reads your project, changes files and runs commands, and shows every step. Type @ to point at a file, and / for ready-made requests.', key: 'Ctrl+L', command: 'pipilot.chat.focus', act: 'Open the chat', art: frame(`${code(50, 74, [150, 190, 120, 210, 160, 90, 180, 130, 200, 110])}<rect class="p" x="390" y="46" width="230" height="264"/><g class="rise"><rect class="e" x="440" y="66" width="160" height="38" rx="12"/>${bar(456, 81, 118, 'n', 8)}</g><g class="rise r2">${bar(410, 126, 170)}${bar(410, 142, 130)}</g><g class="rise r3"><rect class="w" x="410" y="166" width="190" height="62" rx="10"/>${bar(424, 180, 110, 'g')}${bar(424, 196, 140, 'g')}${bar(424, 212, 80, 'g')}</g><rect class="w rise r4" x="406" y="256" width="198" height="38" rx="14"/>`) },
		{ id: 'review', title: 'Keep or undo its changes', text: 'Changed files are listed above the message box. Open one to compare it with what was there, undo a single file, or keep everything.', command: 'pipilot.chat.focus', act: 'Open the chat', art: frame(`<path d="M320 46v264" stroke="var(--line)"/>${code(46, 72, [150, 190, 120, 210])}<g class="rise r2"><rect x="34" y="138" width="276" height="42" fill="#f08d7c" opacity=".2"/>${bar(46, 148, 190)}${bar(58, 165, 130)}<rect x="330" y="138" width="280" height="60" fill="#86c08a" opacity=".22"/>${bar(342, 148, 210, 'g')}${bar(354, 165, 160, 'g')}${bar(342, 182, 120, 'g')}</g>${code(342, 72, [150, 190, 120, 210])}<g class="rise r3"><rect class="e" x="330" y="250" width="96" height="36" rx="12"/>${bar(350, 264, 56, 'n', 8)}<rect class="w" x="438" y="250" width="96" height="36" rx="12"/>${bar(458, 264, 56)}</g>`) },
		{ id: 'browser', title: 'Use the browser', text: 'Open any website beside your code. Point at a part of your page to ask for a change, send text and pictures to the chat, or let PiPilot press and type there itself.', key: 'Ctrl+Alt+B', command: 'pipilot.browser', act: 'Open the browser', art: frame(`<rect class="p" x="60" y="58" width="520" height="26" rx="13"/>${bar(78, 68, 150)}<g class="rise">${bar(60, 112, 230, 't', 18)}${bar(60, 142, 180, 't', 18)}${bar(60, 178, 200)}${bar(60, 194, 170)}</g><g class="rise r2"><rect class="e" x="60" y="222" width="128" height="40" rx="12"/>${bar(82, 238, 84, 'n', 8)}</g><rect class="p rise r2" x="340" y="104" width="240" height="180" rx="14"/><rect class="o rise r3" x="52" y="214" width="144" height="56" rx="15" stroke-dasharray="6 6"/>${cursor(166, 240)}`) },
		{ id: 'phone', title: 'See it on a phone', text: 'Run a mobile app in a phone beside your code. It reloads as files change, and PiPilot can use it like a person and fix what does not work.', key: 'Ctrl+Alt+M', command: 'pipilot.phone', act: 'Open a phone', project: true, art: frame(`${code(56, 80, [150, 190, 120, 210, 160, 90, 180, 130, 200])}<g class="rise"><rect class="w" x="396" y="60" width="138" height="238" rx="24" stroke-width="3"/><rect class="t" x="446" y="70" width="38" height="7" rx="3.500"/></g><g class="rise r2"><rect class="e" x="412" y="92" width="106" height="66" rx="12"/>${bar(424, 132, 60, 'n', 8)}</g><g class="rise r3"><rect class="p" x="412" y="168" width="106" height="34" rx="9"/><rect class="p" x="412" y="210" width="106" height="34" rx="9"/>${bar(424, 181, 62)}${bar(424, 223, 48)}</g><rect class="e rise r4" x="438" y="262" width="54" height="16" rx="8"/>`) },
		{ id: 'free', title: 'Go on with Free AI', text: 'When your prompts run out, choose Free AI in the message box. PiPilot works through Duck.ai in the browser tab, with the same tools and your project’s files.', key: 'Ctrl+Alt+I', command: 'pipilot.freeAi', act: 'Open Free AI', art: frame(`<path d="M390 46v264" stroke="var(--line)"/><g class="rise"><circle class="e" cx="205" cy="116" r="30"/><path class="n" d="m208 96-16 23h12l-3 18 17-23h-12z"/></g><g class="rise r2"><rect class="p" x="70" y="172" width="270" height="84" rx="18"/>${bar(92, 194, 170)}${bar(92, 212, 120)}<circle class="e" cx="314" cy="230" r="12"/></g><g class="rise r3"><path class="o" d="M352 212c50 0 40-60 84-60m-12-9 13 9-13 9"/></g><g class="rise r4"><rect class="p" x="446" y="120" width="150" height="66" rx="12"/>${bar(460, 138, 110)}${bar(460, 154, 80)}</g>`) },
		{ id: 'always', title: 'Give your agent routines', text: 'Every morning, every hour, or when a folder or a web page changes. It asks before it changes something, and goes on in the tray when you close the window.', command: 'pipilot.agent.page', act: 'Meet your agent', art: `<g class="rise"><rect class="w" x="64" y="62" width="280" height="196" rx="16"/><circle class="o" cx="104" cy="102" r="13"/><path class="o" d="M104 95v7l5 4"/>${bar(134, 92, 130)}${bar(134, 107, 90, 't', 6)}<circle class="o" cx="104" cy="160" r="13"/><path class="o" d="M104 153v7l5 4"/>${bar(134, 150, 100)}${bar(134, 165, 120, 't', 6)}<circle class="o" cx="104" cy="218" r="13"/><path class="o" d="M104 211v7l5 4"/>${bar(134, 208, 144)}${bar(134, 223, 76, 't', 6)}</g><g class="rise r2"><rect class="p" x="376" y="118" width="204" height="84" rx="14"/><circle class="e" cx="406" cy="148" r="11"/><path d="m400.500 148 4 4 7-8" fill="none" stroke="var(--on-ember)" stroke-width="2.500" stroke-linecap="round" stroke-linejoin="round"/>${bar(428, 143, 112)}${bar(396, 174, 150, 't', 8)}</g><path class="o rise r3" d="M508 210v36" stroke-dasharray="1 9"/><g class="rise r3"><rect class="w" x="376" y="258" width="204" height="34" rx="10"/><rect class="t" x="392" y="270" width="12" height="10" rx="3"/><rect class="t" x="414" y="270" width="12" height="10" rx="3"/><rect class="e" x="499" y="266" width="18" height="18" rx="5"/>${bar(532, 272, 32, 't', 6)}</g>` },
		{ id: 'cloud', title: 'Send work to the cloud', text: 'With the Pilot plan, a chat goes on in the cloud after you close your computer. Bring the changes back into your project when it is done.', command: 'pipilot.cloudRuns.focus', act: 'See cloud agents', art: `<g class="rise"><path class="w" d="M80 250h210l-18-130a12 12 0 0 0-12-10H110a12 12 0 0 0-12 10z"/><rect class="t" x="62" y="250" width="246" height="12" rx="6"/>${code(122, 136, [80, 110, 60, 100, 70])}</g><path class="o rise r2" d="M300 170c60-50 80-60 118-62" stroke-dasharray="1 9"/><path class="o rise r2" d="m407 99 14 9-12 11"/><g class="rise r3"><path class="p" d="M452 196a42 42 0 0 1-3-84 62 62 0 0 1 119 14 36 36 0 0 1-4 70z"/><circle class="e" cx="506" cy="150" r="20"/><path d="m497 150 7 7 12-14" fill="none" stroke="var(--on-ember)" stroke-width="3.500" stroke-linecap="round" stroke-linejoin="round"/></g>` },
		{ id: 'drop', title: 'Show it, or say it', text: 'Drop pictures, PDFs, documents, files and folders on the chat, or paste a screenshot. Press the microphone to speak your message.', command: 'pipilot.chat.focus', act: 'Open the chat', art: `<rect class="p rise" x="330" y="50" width="240" height="226" rx="20"/><rect class="o" x="346" y="66" width="208" height="194" rx="14" stroke-dasharray="7 8"/><g class="rise r2" transform="rotate(-8 170 130)"><rect class="w" x="90" y="70" width="150" height="110" rx="12"/><circle class="e" cx="130" cy="106" r="11"/><path class="t" d="m98 168 40-38 26 24 22-18 46 32z"/></g><g class="rise r3"><rect class="w" x="150" y="176" width="110" height="104" rx="10"/>${bar(166, 196, 60, 'e')}${bar(166, 214, 78)}${bar(166, 230, 70)}${bar(166, 246, 50)}</g><path class="o rise r4" d="M276 160h44m-12-10 13 10-13 10"/><g class="rise r4"><circle class="e" cx="450" cy="162" r="32"/><path d="M450 148v28M436 162h28" stroke="var(--on-ember)" stroke-width="4" stroke-linecap="round"/></g>` },
		{ id: 'commands', title: 'Find any command', text: 'Everything the editor can do is one search away, with its shortcut beside it. Extensions for VS Code work here too.', key: 'Ctrl+Shift+P', command: 'workbench.action.showCommands', act: 'Show all commands', art: frame(`${code(56, 84, [150, 190, 120, 210, 160, 90, 180, 130, 200])}<g class="rise"><rect class="p" x="150" y="62" width="340" height="206" rx="14"/><rect class="w" x="164" y="76" width="312" height="32" rx="9"/>${bar(178, 89, 90)}</g><g class="rise r2"><rect class="e" x="164" y="118" width="312" height="32" rx="9"/>${bar(178, 130, 130, 'n', 8)}</g><g class="rise r3">${bar(178, 168, 160)}${bar(178, 200, 110)}${bar(178, 232, 140)}${bar(420, 168, 42)}${bar(430, 200, 32)}${bar(412, 232, 50)}</g>`) },
	];
	function tour() {
		const now = LESSONS[lesson];
		const move = to => { lesson = to; draw(); };
		const stage = el('div', { class: 'stage', 'aria-hidden': 'true' });
		// Drawings of this file, never anyone's text.
		stage.innerHTML = `<svg viewBox="0 0 640 320">${now.art}</svg>`;
		const needs = now.project && !state.folder;
		return [el('div', { class: 'tour' },
			el('div', {}, el('h2', {}, 'Get to know PiPilot'), el('ol', {}, ...LESSONS.map(({ id, title }, index) => el('li', {}, el('button', { type: 'button', 'aria-current': index === lesson && 'step', onclick: () => move(index) }, el('span', { class: `tick${state.tried.includes(id) ? ' done' : ''}` }, state.tried.includes(id) && icon('check', 14)), title))))),
			el('div', { class: 'lesson' }, stage, el('h2', {}, now.title), el('p', {}, now.text),
				el('div', { class: 'row' }, button('flame', needs ? 'Open a project first' : now.act, () => { if (needs) { go('home'); return; } say('tried', { step: now.id }); say('command', { command: now.command }); }), now.key && el('kbd', {}, keys(now.key)), el('span', { style: 'flex:1' }), lesson > 0 && button('ghost', 'Back', () => move(lesson - 1), 'left'), lesson < LESSONS.length - 1 ? button('ghost', 'Next', () => { say('tried', { step: now.id }); move(lesson + 1); }) : button('ghost', 'Start building', () => { say('tried', { step: now.id }); go('home'); }))))];
	}

	// ---- Models ------------------------------------------------------------------------------------------------------
	/** The provider that is open, the models each one has, what went wrong with it and what is typed there. */
	let opened, custom;
	const found = {}, problem = {}, finding = new Set(), filter = {}, typed = {};
	const GROUPS = [['Free, without a key', ({ keyless, local }) => keyless && !local], ['On this computer', ({ local }) => local], ['Free with a key', ({ free }) => free], ['Your own key', ({ keyless, free, custom }) => !keyless && !free && !custom], ['Servers you added', ({ custom }) => custom]];
	const look = id => { finding.add(id); delete problem[id]; say('findModels', { id }); };
	function field(label, value, oninput, more = {}) { return el('label', { class: 'field' }, el('span', {}, label), el('input', { value, spellcheck: 'false', autocomplete: 'off', oninput: event => oninput(event.target.value), ...more })); }
	function provider(entry) {
		const { id, name, hint, note, keyless, local, hasKey, keyUrl } = entry;
		const open = opened === id, used = state.models.list.filter(({ provider }) => provider === id);
		const head = el('button', { type: 'button', class: 'head', 'aria-expanded': String(open), onclick: () => { opened = open ? undefined : id; if (!open && !found[id] && (keyless || hasKey || entry.custom)) look(id); draw(); } }, el('b', {}, name), el('span', { class: 'hint' }, hint), el('span', { class: 'state' }, hasKey ? 'Key saved' : used.length && keyless ? 'Ready' : ''), icon('chevron', 15));
		if (!open) return el('div', { class: 'provider' }, head);
		const save = () => { const key = typed[id]?.trim(); if (!key) return; typed[id] = ''; finding.add(id); delete problem[id]; say('key', { id, key }); draw(); };
		const words = (filter[id] ?? '').toLowerCase();
		const list = (found[id] ?? []).filter(({ model }) => model.toLowerCase().includes(words));
		return el('div', { class: 'provider open' }, head, el('div', { class: 'body' },
			note && el('p', {}, note),
			!local && el('div', { class: 'row' }, field(hasKey ? 'Replace the key' : keyless ? 'API key, if you have one' : 'API key', typed[id] ?? '', value => { typed[id] = value; }, { type: 'password', onkeydown: event => { if (event.key === 'Enter') save(); } }), button('flame', 'Save key', save), keyUrl && button('ghost', 'Get a key', () => say('getKey', { id })), hasKey && button('bare', 'Remove key', () => { delete found[id]; say('key', { id, key: '' }); })),
			local && el('div', { class: 'row' }, button('ghost', 'Look again', () => { look(id); draw(); }, 'retry'), button('bare', `Get ${name}`, () => say('getKey', { id }))),
			finding.has(id) ? el('p', { role: 'status' }, `Asking ${name} for its models`) : problem[id] && el('div', { class: 'failed', role: 'alert' }, problem[id]),
			(found[id]?.length > 8) && field('Find a model', filter[id] ?? '', value => { filter[id] = value; redraw = `filter-${id}`; draw(); }, { id: `filter-${id}`, type: 'search' }),
			found[id] && el('div', { class: 'found' }, ...list.slice(0, 60).map(({ model, context, free }) => { const own = `${id}|${model}`, on = state.models.chosen === own; return el('button', { type: 'button', 'aria-pressed': String(on), onclick: () => { if (!on) say('addModel', { provider: id, model, context }); } }, el('span', { class: `tick${on ? ' done' : ''}` }, on && icon('check', 14)), el('b', {}, model), el('small', {}, [free && 'free', context && `${Math.round(context / 1000)}K`].filter(Boolean).join(', '))); }), list.length > 60 && el('p', {}, `${list.length - 60} more. Type a part of the name to find one.`), !list.length && el('p', {}, found[id].length ? 'No model has that name.' : 'It has no models yet.')),
			(problem[id] && (hasKey || entry.custom)) && el('div', { class: 'row' }, field('Name of a model', typed[`${id} model`] ?? '', value => { typed[`${id} model`] = value; }), button('ghost', 'Use it', () => { const model = typed[`${id} model`]?.trim(); if (model) say('addModel', { provider: id, model }); })),
			entry.custom && button('bare', 'Remove this server', () => { opened = undefined; say('removeProvider', { id }); }, 'close')));
	}
	function models() {
		const { list, chosen, providers } = state.models;
		const add = () => { if (custom.sent) return; failed = ''; say('addProvider', custom); custom.sent = true; };
		const form = custom && el('div', { class: 'provider open' }, el('div', { class: 'body' },
			el('div', { class: 'cards', role: 'radiogroup', 'aria-label': 'What the server speaks' }, ...[['openai', 'OpenAI compatible', 'Most servers: /chat/completions'], ['anthropic', 'Anthropic compatible', 'Claude style: /messages']].map(([kind, label, text]) => choice(custom.kind === kind, () => { custom.kind = kind; draw(); }, el('h3', {}, label), el('p', {}, text)))),
			field('Name', custom.name, value => { custom.name = value; }, { placeholder: 'My server' }),
			field('Address', custom.baseUrl, value => { custom.baseUrl = value; }, { placeholder: 'https://api.example.com/v1', inputmode: 'url' }),
			field('API key, if it needs one', custom.key, value => { custom.key = value; }, { type: 'password' }),
			el('div', { class: 'row' }, button('flame', 'Add server', add), button('ghost', 'Cancel', () => { custom = undefined; failed = ''; draw(); }))));
		return [el('div', { class: 'models' }, el('h1', {}, 'Models'), el('p', { class: 'lead' }, 'PiPilot’s own models come with your plan. You can also use free ones, your own keys, or models on your computer. Keys stay in your system’s keychain and go only to their own service.'),
			failed && el('div', { class: 'failed', role: 'alert' }, failed),
			el('section', {}, el('h2', {}, 'In your menu'), el('div', { class: 'found' },
				el('button', { type: 'button', 'aria-pressed': String(!chosen), onclick: () => say('model', { id: null }) }, el('span', { class: `tick${chosen ? '' : ' done'}` }, !chosen && icon('check', 14)), el('b', {}, 'PiPilot'), el('small', {}, signedIn() ? 'your plan' : 'needs an account')),
				...list.map(({ id, label, name }) => el('div', { class: 'line' }, el('button', { type: 'button', 'aria-pressed': String(id === chosen), onclick: () => say('model', { id }) }, el('span', { class: `tick${id === chosen ? ' done' : ''}` }, id === chosen && icon('check', 14)), el('b', {}, label), el('small', {}, name)), el('button', { type: 'button', class: 'bare', title: `Take ${label} out of the menu`, 'aria-label': `Take ${label} out of the menu`, onclick: () => say('removeModel', { id }) }, icon('close', 15)))))),
			...GROUPS.map(([title, of]) => [title, providers.filter(of)]).filter(([, some]) => some.length).map(([title, some]) => el('section', {}, el('h2', {}, title), ...some.map(provider))),
			el('section', {}, form || button('ghost', 'Add your own server', () => { custom = { name: '', kind: 'openai', baseUrl: '', key: '' }; draw(); }, 'plus')))];
	}

	// ---- What is new -------------------------------------------------------------------------------------------------
	function news() {
		return [el('div', { class: 'news' }, ...state.news.flatMap(({ id, title, intro, items = [], fixes = [] }, index) => [
			el('header', { style: index && 'margin-top:56px' }, el('span', { class: 'version' }, `Version ${id}`), el(index ? 'h2' : 'h1', {}, title), el('p', {}, intro)),
			...items.map(({ icon: glyph, title, text, command, action, project }) => el('article', {}, icon(glyph, 22), el('h3', {}, title), el('p', {}, text), command && !(project && !state.folder) && button('ghost', action, () => command === 'pipilot.home' ? go('home') : say('command', { command })))),
			fixes.length > 0 && el('section', {}, el('h3', {}, 'Also better'), el('ul', {}, ...fixes.map(fix => el('li', {}, fix)))),
		]), el('div', { class: 'row', style: 'margin-top:32px' }, button('flame', 'Start building', () => go('home')), button('ghost', 'Take the tour', () => go('tour'))))];
	}

	// ------------------------------------------------------------------------------------------------------------------
	function draw() {
		const had = document.activeElement === words || document.activeElement === name ? document.activeElement : undefined;
		const views = { home: start, setup, tour, news, models };
		const nav = [['home', 'Start'], ['models', 'Models'], ['tour', 'Tour'], ['news', 'What’s new']];
		const top = el('header', { class: 'top' }, el('img', { src: logo, alt: 'PiPilot' }), state.view === 'setup' ? el('nav') : el('nav', { 'aria-label': 'Welcome' }, ...nav.map(([view, label]) => el('button', { type: 'button', class: view === 'news' && state.seen !== state.news[0].id && 'new', 'aria-current': state.view === view && 'page', onclick: () => go(view) }, label))),
			state.view !== 'setup' && state.account && !signedIn() && button('bare', state.signingIn ? 'Signing in' : 'Sign in', () => say('signIn')), state.view !== 'setup' && button('bare', 'Set up', () => go('setup')));
		document.body.replaceChildren(top, el('main', {}, ...views[state.view]()));
		grow();
		if (had) had.focus({ preventScroll: true });
		// The search box of a list is drawn again with each letter.
		if (redraw) { const input = document.getElementById(redraw); redraw = undefined; input?.focus({ preventScroll: true }); input?.setSelectionRange(input.value.length, input.value.length); }
	}
	addEventListener('message', ({ data }) => {
		if (data.type === 'state') {
			const first = !state, was = state?.view, waited = gate && !signedIn();
			state = data;
			if (waited && signedIn()) { gate = false; submit(); }
			// Signed in while setting up: that step is done.
			if (state.view === 'setup' && step === 0 && !first && kept.waiting && signedIn()) step = 1;
			kept.waiting = !!state.signingIn;
			draw();
			if ((first || was !== 'home') && state.view === 'home') words.focus({ preventScroll: true });
		}
		if (data.type === 'parent') { draft.parent = data.path; draft.existing = undefined; draw(); }
		if (data.type === 'existing') { draft.existing = { path: data.path, name: data.name }; draw(); }
		if (data.type === 'found') { finding.delete(data.id); if (data.error) problem[data.id] = data.error; else { delete problem[data.id]; found[data.id] = data.models; } if (data.id === opened) draw(); }
		if (data.type === 'providerAdded') { opened = data.id; finding.add(data.id); custom = undefined; draw(); }
		if (data.type === 'failed') { failed = data.text; busy = false; if (custom) custom.sent = false; draw(); }
	});
	say('ready');
})();
