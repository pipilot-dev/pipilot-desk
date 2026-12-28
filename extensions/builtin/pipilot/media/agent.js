// The Agent page, drawn from what ../always.js says. A form being filled in lives here and survives each redraw.
'use strict';
(() => {
	const host = acquireVsCodeApi();
	const say = (type, more = {}) => host.postMessage({ type, ...more });
	const button = (kind, label, onclick, glyph, more = {}) => el('button', { type: 'button', class: kind, onclick, ...more }, glyph && icon(glyph, 17), el('span', {}, label));
	const flip = (on, label, onclick) => el('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(on), 'aria-label': label, title: label, onclick });
	const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
	const KINDS = { daily: 'At a time of day', every: 'Again and again', folder: 'When a folder changes', page: 'When a web page changes', once: 'Once', manual: 'Only when I start it' };
	const WEEK = [1, 2, 3, 4, 5];
	let state, form, failed = '';

	const ready = () => [
		['Morning brief', 'Look at the news about my field, the weather where I am, and today’s notes in my notes folder. Tell me in five short lines what matters today.', { kind: 'daily', time: '08:30', days: WEEK }],
		['Tidy my downloads', 'Sort the new files of my Downloads folder into folders by kind: Documents, Pictures, Installers, Archives. Give files with meaningless names a clear one. Never delete or overwrite anything.', { kind: 'folder', path: `${state.home}${state.separator}Downloads` }],
		['Watch a page', 'Tell me in one or two sentences what is new on this page. Stay quiet about dates, counters and advertising.', { kind: 'page', url: '', minutes: 60 }],
		['Check in', 'Read my to-do list and look for what is due or stuck. Do what you can do safely by yourself. Tell me only if something needs me.', { kind: 'every', minutes: 60, from: '09:00', to: '18:00', days: WEEK }],
		['Nightly tests', 'In my project folder, get the latest changes and run the tests. If something fails, find out why and tell me which change broke it. Do not change the code.', { kind: 'daily', time: '02:00' }],
		['Weekly report', 'Open my sales spreadsheet, add up this week by product, and make a short report with a table next to it. Tell me what stands out.', { kind: 'daily', time: '16:00', days: [5] }],
	];
	const blank = () => ({ name: '', task: '', when: { kind: 'daily', time: '09:00' }, free: false, apps: [] });
	const start = routine => { form = structuredClone(routine); failed = ''; draw(); document.querySelector('.form')?.scrollIntoView({ block: 'center' }); document.querySelector('.form input')?.focus(); };
	const close = () => { form = undefined; failed = ''; draw(); };

	// ---- The form ----------------------------------------------------------------------------------------------------
	const field = (label, input, small) => el('label', { class: small ? 'field small' : 'field' }, label, input);
	const write = (key, props = {}, on = form.when) => { const input = el('input', { ...props, oninput: () => { on[key] = props.type === 'number' ? Number(input.value) : input.value; } }); input.value = on[key] ?? ''; return input; };
	function whenFields() {
		const { when } = form;
		const days = () => el('div', { class: 'days', role: 'group', 'aria-label': 'Days' }, DAYS.map(([day, label]) => {
			const chosen = !when.days || when.days.includes(day);
			return el('button', { type: 'button', 'aria-pressed': String(chosen), onclick: () => { const now = when.days ?? DAYS.map(([each]) => each); when.days = chosen ? now.filter(each => each !== day) : [...now, day]; draw(); } }, label);
		}));
		switch (when.kind) {
			case 'daily': return [el('div', { class: 'row' }, field('Time', write('time', { type: 'time' }), true)), days()];
			case 'every': return [el('div', { class: 'row' }, field('Every (minutes)', write('minutes', { type: 'number', min: '10', step: '5' }), true), field('From', write('from', { type: 'time' }), true), field('To', write('to', { type: 'time' }), true)), days()];
			case 'once': return [el('div', { class: 'row' }, field('Day and time', write('at', { type: 'datetime-local' })))];
			case 'folder': return [el('div', { class: 'row' }, field('Folder', write('path', { spellcheck: 'false' })), button('ghost', 'Choose', () => say('folder'), 'folder'))];
			case 'page': return [el('div', { class: 'row' }, field('Address', write('url', { spellcheck: 'false', placeholder: 'https://' })), field('Look every (minutes)', write('minutes', { type: 'number', min: '15', step: '15' }), true)), el('p', { class: 'note' }, 'Looking costs nothing. Your agent starts only when the page says something new. It sees the page as a visitor who is not signed in.')];
			default: return [];
		}
	}
	function drawForm() {
		const task = el('textarea', { 'aria-label': 'What should it do?', oninput: () => { form.task = task.value; }, placeholder: 'Each step, where things are, and what you want to hear back' });
		task.value = form.task;
		const kind = el('select', { onchange: () => { form.when = { daily: { kind: 'daily', time: '09:00' }, every: { kind: 'every', minutes: 60, from: '09:00', to: '18:00' }, folder: { kind: 'folder', path: '' }, page: { kind: 'page', url: '', minutes: 60 }, once: { kind: 'once', at: '' }, manual: { kind: 'manual' } }[kind.value]; draw(); } }, Object.entries(KINDS).map(([value, label]) => el('option', { value, selected: form.when.kind === value }, label)));
		const apps = el('input', { placeholder: 'Such as Excel, Notes', spellcheck: 'false', oninput: () => { form.apps = apps.value.split(',').map(app => app.trim()).filter(Boolean); } });
		apps.value = form.apps.join(', ');
		const free = el('input', { type: 'checkbox', onchange: () => { form.free = free.checked; } });
		free.checked = form.free;
		return el('form', { class: 'form', onsubmit: event => { event.preventDefault(); say('save', { routine: form }); } },
			field('Name', write('name', { maxlength: '80' }, form)),
			el('div', { class: 'field', style: 'flex:none' }, 'What should it do?', task),
			field('When', kind), whenFields(),
			field('Apps it may use without asking', apps),
			el('label', { class: 'check' }, free, el('span', {}, 'Work without asking', el('small', {}, 'It runs commands and changes files by itself. Otherwise it waits for your answer.'))),
			failed && el('p', { class: 'failed', role: 'alert' }, failed),
			el('div', { class: 'row' }, el('button', { type: 'submit', class: 'flame' }, form.id ? 'Save' : 'Add routine'), button('ghost', 'Cancel', close), form.id && button('bare', 'Delete', () => { say('remove', { id: form.id }); close(); })));
	}

	// ---- The page ----------------------------------------------------------------------------------------------------
	const words = el('textarea', { 'aria-label': 'What should your agent take care of?', placeholder: 'What should your agent take care of?', maxlength: '20000', oninput: () => { ask.disabled = !words.value.trim(); }, onkeydown: event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); } } });
	const send = () => { const text = words.value.trim(); if (!text) return; say('ask', { text }); words.value = ''; ask.disabled = true; };
	const ask = button('flame', 'Ask it', send, 'up', { disabled: true });
	const box = el('div', { class: 'box' }, words, el('div', { class: 'tools' }, button('bare', 'Show it how', () => say('teach'), 'side', { title: 'Do the task once while it watches, and it writes the routine' }), ask));

	function status() {
		const waiting = state.runs.filter(run => run.status === 'waiting').length;
		if (waiting) return ['Waiting for you: ', el('b', {}, waiting === 1 ? state.runs.find(run => run.status === 'waiting').line : `${waiting} questions`)];
		if (state.paused) return ['Paused. Nothing starts by itself.'];
		const working = state.runs.find(run => run.status === 'working');
		if (working) return ['Working on ', el('b', {}, working.name)];
		const due = state.routines.filter(({ on, nextAt, when }) => on && nextAt && when.kind !== 'page').sort((a, b) => a.nextAt - b.nextAt)[0];
		if (due) return [`${due.next}: `, el('b', {}, due.name)];
		return ['It works on this computer while it is on: on time, when something changes, or when you ask.'];
	}
	const routineRow = routine => el('div', { class: routine.on ? 'routine' : 'routine off' },
		flip(routine.on, routine.on ? `Turn ${routine.name} off` : `Turn ${routine.name} on`, () => say('turn', { id: routine.id, on: !routine.on })),
		el('button', { type: 'button', class: 'what', title: 'Edit', onclick: () => start(routine) }, el('b', {}, routine.name), el('span', {}, [routine.words, routine.on && routine.next !== routine.words && routine.next, routine.free && 'works without asking'].filter(Boolean).join('  ·  '))),
		el('div', { class: 'ends' }, button('bare', routine.live ? 'Working' : 'Run now', () => say('runNow', { id: routine.id }), routine.live ? undefined : 'right', { disabled: routine.live }), button('bare', 'Edit', () => start(routine))));
	const runRow = run => el('button', { type: 'button', class: 'run', onclick: () => say('open', { id: run.id }) },
		el('i', { class: run.status }), el('div', { style: 'min-width:0' }, el('b', {}, run.name), el('span', {}, run.line || run.label)),
		el('small', {}, run.at), el('small', { class: run.status === 'waiting' ? 'waits' : '' }, run.status === 'waiting' ? 'Answer' : run.label));
	const setting = (name, about, on, type) => el('div', { class: 'setting' }, el('div', {}, el('b', {}, name), el('p', {}, about)), typeof on === 'boolean' ? flip(on, name, () => say(type, { value: !on })) : button('ghost', on, () => say(type)));

	function draw() {
		if (!state) return;
		const focused = document.activeElement === words, top = scrollY;
		document.querySelector('main')?.remove();
		document.body.append(el('main', {},
			el('header', { class: 'head' }, el('div', {}, el('h1', {}, 'Your always-on agent'), el('p', {}, ...status())), state.routines.length > 0 && button('ghost', state.paused ? 'Resume' : 'Pause all', () => say('pause', { paused: !state.paused }))),
			box,
			el('section', {},
				el('div', { class: 'title' }, el('h2', {}, 'Routines'), !form && button('ghost', 'New routine', () => start(blank()), 'plus')),
				form && drawForm(),
				state.routines.length ? el('div', { class: 'rows', style: form ? 'margin-top:18px' : '' }, state.routines.filter(({ id }) => id !== form?.id).map(routineRow)) : !form && el('p', { class: 'none' }, 'Work it does by itself. Tell it above what you need, or begin with one of these.'),
				!form && el('div', { class: 'ideas', style: 'justify-content:flex-start;margin-top:14px' }, ready().map(([name, task, when]) => el('button', { type: 'button', onclick: () => start({ ...blank(), name, task, when }) }, name)))),
			el('section', {}, el('div', { class: 'title' }, el('h2', {}, 'What it did'), button('ghost', 'New chat', () => say('talk'))),
				state.runs.length ? el('div', { class: 'rows' }, state.runs.map(runRow)) : el('p', { class: 'none' }, 'Each run and chat is kept here, with every step it took.')),
			el('section', {}, el('div', { class: 'title' }, el('h2', {}, 'Settings')), el('div', { class: 'rows' },
				setting('Use my apps', 'It sees your screen and uses the mouse and keyboard. It asks before each app, and a Stop button stays on top.', state.computerUse, 'computerUse'),
				setting('Keep working when I close PiPilot', 'While it has routines, closing the window leaves your agent working. Its icon in the tray opens, pauses or quits.', state.background, 'background'),
				state.canLogin && setting('Start with my computer', 'PiPilot starts in the background when you sign in.', state.atLogin, 'atLogin'),
				setting('What it remembers', 'What you told it to keep in mind, in a file you can edit.', 'Open', 'memory')))));
		if (focused) words.focus();
		scrollTo(0, top);
	}
	addEventListener('message', ({ data }) => {
		if (data.type === 'state') {
			state = data;
			// What is being typed must not lose its place: the form is drawn again only by what the person does in it.
			if (!form || !document.querySelector('.form')?.contains(document.activeElement)) draw();
		}
		if (data.type === 'edit') start(state.routines.find(({ id }) => id === data.routine) ?? blank());
		if (data.type === 'saved') close();
		if (data.type === 'failed') { failed = data.text; if (form) draw(); else { document.querySelector('.head').after(el('p', { class: 'failed', role: 'alert' }, failed)); } }
		if (data.type === 'folder' && form?.when.kind === 'folder') { form.when.path = data.path; draw(); }
	});
	say('ready');
})();
