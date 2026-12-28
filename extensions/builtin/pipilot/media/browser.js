// The browser tab's toolbar. The website itself is a page of the system's web engine that the IDE lays over #stage;
// requests that start with `site: true` go to it and never reach the extension.
'use strict';
(() => {
	const host = acquireVsCodeApi();
	const AGENTS = { phone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1', tablet: 'Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1' };
	const SIZES = { desktop: ['Full width'], tablet: ['Tablet, 820 × 1180', 820, 1180, 18], phone: ['Phone, 390 × 844', 390, 844, 34] };
	Object.assign(ICONS, {
		desktop: 'M2 3.500h12v7.500H2zM6 13.500h4', tablet: 'M3.500 2h9v12h-9zM7.300 12h1.400', back: 'M13 8H3.500M7.300 4.200 3.500 8l3.800 3.800', forward: 'M3 8h9.500M8.700 4.200 12.500 8l-3.800 3.800',
		star: 'm8 2.300 1.750 3.700 4 .5-2.950 2.800.75 4L8 11.350 4.450 13.300l.75-4L2.250 6.500l4-.5z', camera: 'M2.500 5h2.700l1-1.500h3.600l1 1.500h2.700v7.500h-11zM10.200 8.500a2.200 2.200 0 1 1-4.400 0 2.200 2.200 0 0 1 4.400 0Z',
		pointer: 'M6.500 13.500h-4v-11h11v4M8 8l5.500 2-2.400 1.100L10 13.500z', outside: 'M9.500 2.500h4v4M13.500 2.500 7.500 8.500M12 9.500v4H2.500V4h4', less: 'M3 8h10', send: 'M2.500 3h11v8H7.200l-3 2.500V11H2.500zM8 5v4M6 7h4', image: 'M2.500 3h11v10h-11zM2.500 11l3.200-3.200 2.300 2.300 2-2 3.500 3.500M6.500 6h.01', voice: 'M3 6.500v3M5.500 4.500v7M8 2.500v11M10.500 4.500v7M13 6.500v3', chat: 'M2.500 3.500h11v7.500H7l-3 2.500V11H2.500z', save: 'M8 2.500v7.500M4.700 7 8 10.300 11.300 7M3 13.500h10', file: 'M4 2h5l3 3v9H4zM9 2v3h3', text: 'M3 4h10M3 7h10M3 10h6',
		bin: 'M3 4.500h10M6.500 4.500v-2h3v2M4.500 4.500l.6 9h5.800l.6-9',
	});
	const site = (op, more) => host.postMessage({ site: true, op, ...more });
	const web = /^https?:\/\//i;
	/** The AI chat anyone can use without an account. Its page is the site's own: nothing here talks to it for the person. */
	const FREE = /^https:\/\/(www\.)?duck\.ai(\/|$)/i;
	const saved = host.getState() ?? {};
	let state = { url: '', title: '', loading: false, progress: 0, back: false, forward: false };
	let library = { history: [], bookmarks: [] };
	let servers = [];
	let mode = 'say', shown = '', size = saved.size ?? 'desktop', zoom = 1, side = saved.side, script = '', agent, started = false, picking = false, nextId = 0, failedAt;
	const lines = [];
	const waiting = new Map();

	const tool = (name, title, onclick, more = {}) => el('button', { title, 'aria-label': title, onclick, ...more }, icon(name, 17));
	const back = tool('back', 'Back', () => site('back'));
	const forward = tool('forward', 'Forward', () => site('forward'));
	const reload = tool('retry', 'Reload', () => again());
	const suggestions = el('div', { id: 'suggest', role: 'listbox', hidden: true, 'aria-label': 'Suggestions' });
	const address = el('input', { type: 'text', inputmode: 'url', role: 'combobox', 'aria-controls': 'suggest', 'aria-expanded': 'false', placeholder: 'Search or enter an address', 'aria-label': 'Address', spellcheck: 'false', autocomplete: 'off', onfocus: () => address.select(), oninput: () => suggest(), onkeydown: event => pickSuggestion(event), onblur: () => { closeSuggestions(); address.value = shown; } });
	const star = tool('star', 'Bookmark this page', () => host.postMessage({ type: 'bookmark', url: state.url, title: state.title, on: !kept() }), { class: 'in', 'aria-pressed': 'false' });
	const scale = el('button', { class: 'scale', title: 'Back to 100%', hidden: true, onclick: () => setZoom(1) });
	const sizes = Object.entries(SIZES).map(([name, [title]]) => tool(name, title, () => setSize(name), { 'aria-pressed': 'false', 'data-size': name }));
	const pick = tool('pointer', 'Point at something for PiPilot', () => picking ? unpick() : startPick(), { 'aria-pressed': 'false' });
	const camera = tool('camera', 'Send a picture of the page to PiPilot', async () => { const data = await ask('shot'); if (data) host.postMessage({ type: 'shot', data, url: state.url }); });
	const share = tool('send', 'Send something from this page to PiPilot', () => { offering = !trayShown(); drawTray(); look(); }, { 'aria-pressed': 'false' });
	const free = el('button', { class: 'free', title: 'Free AI: chat, pictures and voice, without an account', 'aria-label': 'Free AI', onclick: () => host.postMessage({ type: 'freeAi', kind: 'chat' }) }, icon('spark', 16), el('span', {}, 'Free AI'));
	const faults = el('b', { class: 'count', hidden: true });
	const panels = tool('side', 'Console, history and bookmarks', () => openSide(side ? undefined : 'console'), { 'aria-pressed': 'false' });
	panels.append(faults);
	const bar = el('header', {}, back, forward, reload,
		el('form', { onsubmit: event => { event.preventDefault(); const value = suggestions.querySelector('[aria-selected=true]')?.dataset.url ?? address.value; shown = value; address.blur(); host.postMessage({ type: 'go', address: value }); } }, address, scale, star),
		el('div', { class: 'group', role: 'group', 'aria-label': 'Page size' }, ...sizes), pick, camera, share, panels, free, tool('plus', 'New browser tab', () => host.postMessage({ type: 'open' })));
	const progress = el('div', { id: 'progress', hidden: true });
	const findText = el('input', { type: 'text', placeholder: 'Find on this page', 'aria-label': 'Find on this page', oninput: () => find(false), onkeydown: event => { if (event.key === 'Enter') { event.preventDefault(); find(event.shiftKey); } if (event.key === 'Escape') { event.preventDefault(); closeFind(); } } });
	const found = el('span', { role: 'status' });
	const finder = el('div', { id: 'find', hidden: true }, findText, found, tool('up', 'Previous match', () => find(true)), tool('chevron', 'Next match', () => find(false)), tool('close', 'Close', () => closeFind()));
	const stage = el('div', { id: 'stage' });
	const drawer = el('aside', { hidden: true, 'aria-label': 'Console, history and bookmarks' });
	const tray = el('section', { id: 'tray', hidden: true, 'aria-label': 'Send to PiPilot' });
	document.body.append(bar, progress, finder, el('div', { id: 'body' }, stage, drawer, suggestions), tray);

	const kept = () => library.bookmarks.some(({ url }) => url === state.url);
	const pretty = url => { try { const { host, pathname, search } = new URL(url); return host + (pathname === '/' ? '' : pathname) + search; } catch { return url; } };

	// --- suggestions: pages the person kept or opened. They take the website's place, which is drawn above this page. ---
	function suggest() {
		const words = address.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
		const pages = new Map([...library.bookmarks, ...library.history].reverse().map(page => [page.url, page]));
		const matches = words.length ? [...pages.values()].reverse().filter(({ url, title }) => words.every(word => `${url} ${title}`.toLowerCase().includes(word))).slice(0, 8) : [];
		suggestions.replaceChildren(...matches.map(({ url, title }) => el('div', { role: 'option', 'aria-selected': 'false', 'data-url': url, onmousedown: event => { event.preventDefault(); address.value = url; address.form.requestSubmit(); } }, icon(library.bookmarks.some(mark => mark.url === url) ? 'star' : 'clock'), el('strong', {}, title || pretty(url)), el('small', {}, pretty(url)))));
		suggestions.hidden = !matches.length; address.setAttribute('aria-expanded', String(!!matches.length)); place();
	}
	function closeSuggestions() { if (suggestions.hidden) return; suggestions.hidden = true; suggestions.replaceChildren(); address.setAttribute('aria-expanded', 'false'); place(); }
	function pickSuggestion(event) {
		if (event.key === 'Escape') { if (suggestions.hidden) address.blur(); else closeSuggestions(); event.preventDefault(); return; }
		const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
		if (!move || suggestions.hidden) return;
		event.preventDefault();
		const options = [...suggestions.children];
		const next = options.findIndex(option => option.getAttribute('aria-selected') === 'true') + move;
		options.forEach((option, index) => option.setAttribute('aria-selected', String(index === (next + options.length) % options.length)));
	}

	// --- the website ---
	/** One question for the website; undefined when it does not answer. */
	function ask(op, more) {
		return new Promise(resolve => {
			const id = ++nextId;
			const timer = setTimeout(() => { waiting.delete(id); resolve(undefined); }, 10_000);
			waiting.set(id, value => { clearTimeout(timer); waiting.delete(id); resolve(value); });
			site(op, { id, ...more });
		});
	}
	const inPage = request => ask('eval', { script: `(${script})(${JSON.stringify(request)})` });
	let placed = '';
	/** Tells the IDE where the website goes: over the stage, and only while there is one to show. */
	function place() {
		const box = stage.getBoundingClientRect();
		const [, width, height] = SIZES[size];
		const pad = width ? 22 : 0;
		const where = { visible: mode === 'page' && suggestions.hidden && box.width > 40 && box.height > 40, top: box.top + pad, right: innerWidth - box.right + pad, bottom: innerHeight - box.bottom + pad, left: box.left + pad, width, height };
		const key = JSON.stringify(where);
		if (key !== placed) { placed = key; site('place', where); }
	}
	new ResizeObserver(place).observe(stage);
	addEventListener('resize', place);
	function load(url) {
		failedAt = undefined;
		if (!started) { started = true; site('start'); }
		useAgent();
		mode = 'page'; shown = url; address.value = url;
		state = { ...state, url, title: '', loading: true, progress: 5 };
		stage.replaceChildren(...SIZES[size][1] ? [el('div', { class: 'device' })] : []);
		site('go', { url });
		placed = ''; place(); show();
	}
	function useAgent() { if (agent !== size && started) { const was = agent; agent = size; site('agent', { value: AGENTS[size] ?? '' }); return was !== undefined; } }
	const again = () => { if (failedAt) load(failedAt); else if (mode === 'page') site(state.loading ? 'stop' : 'reload'); };
	function setSize(name) {
		if (!(name in SIZES)) return;
		size = name;
		const [, width, height, radius] = SIZES[name];
		stage.classList.toggle('sized', !!width);
		if (width) for (const [key, value] of [['--w', width], ['--h', height], ['--r', radius]]) stage.style.setProperty(key, `${value}px`);
		for (const button of sizes) button.setAttribute('aria-pressed', String(button.dataset.size === name));
		if (mode === 'page') { stage.replaceChildren(...width ? [el('div', { class: 'device' })] : []); if (useAgent()) site('reload'); }
		keep(); place();
	}
	function setZoom(value) { zoom = Math.min(3, Math.max(0.3, Math.round(value * 10) / 10)); site('zoom', { value: zoom }); scale.hidden = zoom === 1; scale.textContent = `${Math.round(zoom * 100)}%`; }
	const keep = () => host.setState({ size, side });
	function show() {
		back.disabled = !state.back; forward.disabled = !state.forward;
		const busy = mode === 'page' && state.loading;
		reload.replaceChildren(icon(busy ? 'close' : 'retry', 17));
		for (const name of ['title', 'aria-label']) reload.setAttribute(name, busy ? 'Stop' : 'Reload');
		progress.hidden = !busy; progress.style.setProperty('--done', `${Math.max(8, state.progress)}%`);
		const page = mode === 'page' && web.test(state.url);
		star.disabled = pick.disabled = camera.disabled = share.disabled = !page;
		free.setAttribute('aria-pressed', String(page && FREE.test(state.url)));
		drawTray();
		star.setAttribute('aria-pressed', String(page && kept())); star.title = kept() ? 'Remove the bookmark' : 'Bookmark this page';
		const count = lines.filter(line => line.level === 'error').length;
		faults.hidden = !count; faults.textContent = count > 99 ? '99+' : count;
	}
	function say({ title, text, busy, outside }) {
		mode = 'say';
		stage.replaceChildren(el('main', {}, busy && el('i'), el('h1', {}, title), text && el('p', {}, text), (failedAt || outside) && el('div', { class: 'row' }, failedAt && el('button', { onclick: again }, 'Try again'), outside && el('button', { class: 'plain', onclick: () => host.postMessage({ type: 'outside', url: outside }) }, 'Open in your browser'))));
		place(); show();
	}
	function home() {
		mode = 'home'; shown = ''; address.value = '';
		const tiles = (title, items) => items.length > 0 && el('section', {}, el('h2', {}, title), el('div', { class: 'tiles' }, ...items.map(({ url, title, live }) => el('button', { onclick: () => host.postMessage({ type: 'go', address: url }) }, el('b', { class: live ? 'live' : undefined }, live ? '' : (title || pretty(url)).trim().charAt(0).toUpperCase()), el('span', {}, el('strong', {}, title || pretty(url)), el('small', {}, pretty(url)))))));
		const recent = library.history.filter(({ url }) => !library.bookmarks.some(mark => mark.url === url)).slice(0, 6);
		stage.replaceChildren(el('main', { class: 'home' }, el('h1', {}, 'Where to?'), el('p', {}, 'Search the web, or open an app you are running.'), tiles('Running on this computer', servers), freeTiles(), tiles('Bookmarks', library.bookmarks.slice(0, 8)), tiles('Recent', recent)));
		place(); show();
	}

	const freeTiles = () => el('section', {}, el('h2', {}, 'Free AI'), el('div', { class: 'tiles' }, ...[['chat', 'chat', 'Chat', 'Ask anything'], ['image', 'image', 'Pictures', 'Describe one and get it'], ['voice', 'voice', 'Voice', 'Talk and listen']].map(([kind, picture, title, text]) => el('button', { onclick: () => host.postMessage({ type: 'freeAi', kind }) }, el('b', { class: 'ai' }, icon(picture, 18)), el('span', {}, el('strong', {}, title), el('small', {}, text))))), el('p', { class: 'note' }, 'Duck.ai, by DuckDuckGo. No account needed; its daily limits apply. Send any answer or picture to PiPilot from the bar under the page.'));

	// --- the bar under the page: its text, pictures and saved files, on their way to PiPilot ---
	let offering, file, said, saidUntil, returns = false, newest, around = {}, drawn = '', looking = false;
	/** Always there on the AI chat, and on other pages when asked for or when a file was saved. */
	const trayShown = () => !!file || (mode === 'page' && (offering ?? FREE.test(state.url)));
	const nameOf = path => path.split(/[\\/]/).at(-1);
	function drawTray() {
		const shown = trayShown();
		share.setAttribute('aria-pressed', String(shown));
		const key = shown && JSON.stringify([mode, file, said, around, returns, auto, FREE.test(state.url)]);
		if (key === drawn) return;
		drawn = key;
		tray.hidden = !shown;
		if (!shown) return;
		const chip = (name, title, detail, onclick) => el('button', { class: 'chip', title: detail ? `${title}: ${detail}` : title, onclick }, icon(name, 15), el('strong', {}, title), detail && el('small', {}, detail));
		const page = mode === 'page';
		const { selection, answer, chat, pictures = [] } = page ? around : {};
		const things = file ? [el('span', { class: 'saved' }, icon('file', 15), el('strong', {}, nameOf(file)), el('small', {}, `Saved in ${file.split(/[\\/]/).at(-2) || 'your files'}`)), chip('send', 'Send to PiPilot', '', () => host.postMessage({ type: 'file', path: file })), chip('outside', 'Show in folder', '', () => host.postMessage({ type: 'reveal', path: file }))] : [
			selection && chip('text', 'Selection', selection, () => take('selection')),
			answer && (returns && FREE.test(state.url) ? el('button', { class: 'chip primary', title: `Put this answer in the chat: ${answer}`, onclick: () => take('answer') }, icon('send', 15), el('strong', {}, 'Put answer in chat')) : chip('spark', 'Last answer', answer, () => take('answer'))),
			...pictures.map(({ src, thumb }, index) => el('span', { class: 'picture', role: 'group', 'aria-label': `Picture ${index + 1}` }, el('button', { title: 'Send this picture to PiPilot', 'aria-label': `Send picture ${index + 1} to PiPilot`, onclick: () => grab(src, 'image') }, thumb ? el('img', { src: thumb, alt: '' }) : icon('image', 18)), el('button', { title: 'Save this picture in your project', 'aria-label': `Save picture ${index + 1} in your project`, onclick: () => grab(src, 'saveImage') }, icon('save', 14)))),
			FREE.test(state.url) && !returns && el('button', { class: 'chip', title: 'Puts instructions, your list of files and the open file in the message box, so that its answers can change files here once you approve them', onclick: () => host.postMessage({ type: 'format' }) }, icon('file', 15), el('strong', {}, 'Let it edit my project')),
			FREE.test(state.url) ? chat && chip('chat', 'Whole chat', '', () => take('page')) : chip('file', 'Page text', '', () => take('page')),
		].filter(Boolean);
		tray.replaceChildren(el('span', { class: 'label' }, file ? 'Downloaded' : 'Send to PiPilot'), el('div', { class: 'things' }, ...things, (!things.length || auto) && el('small', {}, returns ? `${returns === 'write' ? 'Write your request at the end of the message there; it sends by itself.' : 'Your message is ready there and goes by itself.'} ${auto ? 'The answer comes back by itself.' : 'The answer comes back from here.'}` : 'Answers and pictures from this chat show here. You can also select any text.')), el('span', { role: 'status' }, said), tool('close', 'Hide this bar', () => { if (file) file = undefined; else offering = false; drawTray(); }));
	}
	function tell(text, time = 4000) { said = text; clearTimeout(saidUntil); saidUntil = setTimeout(() => { said = undefined; drawTray(); }, time); drawTray(); }
	async function look() {
		if (looking || !trayShown() || mode !== 'page' || document.hidden) return;
		looking = true;
		const value = (await inPage({ action: 'look' }))?.value;
		looking = false;
		const { stamp, writing, ...rest } = value ?? {};
		around = rest; drawTray(); newest = stamp; comeBack({ stamp, writing });
	}
	setInterval(look, 900);
	async function take(what) {
		if (what === 'answer') taken = newest;
		const { text, question, size } = (await inPage({ action: 'take', what }))?.value ?? {};
		if (text) host.postMessage({ type: 'text', what, text, question, size, url: state.url, ai: FREE.test(state.url) }); else tell('That is not on the page any more.');
	}
	async function grab(src, type) {
		tell('Getting the picture…');
		await inPage({ action: 'grab', src });
		let value;
		for (let tries = 0; tries < 60; tries++) { value = (await inPage({ action: 'grabbed' }))?.value; if (value && !value.waiting) break; await new Promise(resolve => setTimeout(resolve, 200)); }
		// The page may not read another site's picture; the extension can fetch it.
		if (value?.data) host.postMessage({ type, data: value.data }); else if (/^https:/.test(src)) host.postMessage({ type, src }); else tell('This picture could not be read.');
	}
	/** PiPilot's website, opened with nobody signed in, is signed in as the person in the chat. Its scripts come after the page. */
	const OURS = /^https:\/\/(www\.|app\.)?pipilot\.dev(\/|$)/;
	let asking = false;
	async function signIn() {
		if (asking) return;
		asking = true;
		try {
			for (let tries = 0; tries < 12 && OURS.test(state.url); tries++) {
				if ((await inPage({ action: 'signedOut' }))?.value) { host.postMessage({ type: 'signIn' }); return; }
				await new Promise(resolve => setTimeout(resolve, 500));
			}
		} finally { asking = false; }
	}
	/** Goes to a part of the AI chat, puts the text in its box and sends it: no round waits for a press of send. */
	let auto = false, taken, seen, same = 0;
	/** While the agent waits for the free AI, its finished answer goes to the chat by itself: one that is the same at three looks. */
	function comeBack({ stamp, writing } = {}) {
		same = stamp && stamp === seen && !writing ? same + 1 : 0;
		seen = stamp;
		if (!auto || !stamp || same < 2 || stamp.split(':')[0] === taken?.split(':')[0]) return;
		auto = false;
		take('answer');
	}
	/** Pictures and PDFs go in the page's own file box, in parts: they can be large. */
	async function attach(files) {
		for (const [index, { data }] of files.entries()) for (let at = 0; at < data.length; at += 400_000) await inPage({ action: 'part', index, start: !at, data: data.slice(at, at + 400_000) });
		let done;
		for (let tries = 0; tries < 10 && !done; tries++) { done = (await inPage({ action: 'attach', files: files.map(({ name, type }) => ({ name, type })) }))?.value?.done; if (!done) await new Promise(resolve => setTimeout(resolve, 400)); }
		tell(done ? `Attached ${files.map(({ name }) => name).join(', ')}` : 'The page did not take your files. Attach them there yourself.');
	}
	/** A message that left the box without the page showing it is lost: it goes back in the box, for the person to send. */
	let rounds = 0;
	async function notLost(text, before, round) {
		let sight;
		for (let looks = 0; looks < 20; looks++) {
			await new Promise(resolve => setTimeout(resolve, 400));
			if (round !== rounds || !FREE.test(state.url)) return;
			sight = (await inPage({ action: 'went', text, before }))?.value ?? sight;
			if (sight?.went) return;
		}
		if (!sight) return;
		if (!sight.boxed) await inPage({ action: 'fill', text, first: true });
		tell('Duck.ai did not take your message. It is in the box there: check it and press Ask.', 60_000);
	}
	async function useFree({ kind, text, back, fresh, files = [], auto: waits }) {
		const names = { image: ['new image', 'create image'], voice: ['new voice chat', 'voice chat'] }[kind];
		const until = Date.now() + 20_000, round = ++rounds;
		for (; Date.now() < until; await new Promise(resolve => setTimeout(resolve, 400))) {
			if (mode !== 'page' || !FREE.test(state.url)) continue;
			if (fresh) { if (!(await inPage({ action: 'press', names: ['new chat'] }))?.value?.done) continue; fresh = false; await new Promise(resolve => setTimeout(resolve, 800)); }
			const request = names ? { action: 'press', names } : { action: 'fill', text, first: back };
			if ((await inPage(request))?.value?.done) {
				if (files.length) await attach(files);
				taken = (await inPage({ action: 'look' }))?.value?.stamp; auto = !!waits; same = 0; site('focus');
				// Each round sends itself: after the files, so a picture goes with its message. It keeps trying until the
				// text actually leaves the box; if it never does, say so instead of leaving the person to find it out.
				if (!names && text) {
					const before = (await inPage({ action: 'went', text }))?.value?.mine;
					let sent;
					for (let tries = 0; tries < 25 && !sent; tries++) { sent = (await inPage({ action: 'send' }))?.value?.done; if (!sent) await new Promise(resolve => setTimeout(resolve, 300)); }
					if (!sent) tell('It would not send by itself. Press send there.');
					notLost(text, before, round);
				}
				return;
			}
		}
		if (text) tell('The page did not take your text. Copy it there yourself.');
	}

	// --- the side: console, history, bookmarks ---
	function openSide(name) { side = name; keep(); drawSide(); place(); }
	const ago = time => { const minutes = Math.round((Date.now() - time) / 60_000); return minutes < 1 ? 'now' : minutes < 60 ? `${minutes} min` : minutes < 1440 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1440)} d`; };
	const entry = (line, count = 1) => el('li', { class: line.level }, el('span', {}, line.text), count > 1 && el('b', {}, count));
	function drawSide() {
		drawer.hidden = !side; panels.setAttribute('aria-pressed', String(!!side));
		if (!side) return;
		const tab = (name, title) => el('button', { role: 'tab', 'aria-selected': String(side === name), onclick: () => openSide(name) }, title);
		const link = ({ url, title, at }) => el('li', {}, el('button', { title: url, onclick: () => host.postMessage({ type: 'go', address: url }) }, el('strong', {}, title || pretty(url)), el('small', {}, pretty(url))), at ? el('time', {}, ago(at)) : tool('close', 'Remove the bookmark', () => host.postMessage({ type: 'bookmark', url, on: false })));
		const links = { history: library.history.slice(0, 200), bookmarks: library.bookmarks }[side];
		const list = el('ul', { class: side });
		if (links) list.append(...links.map(link)); else list.append(...lines.slice(-400).map(line => entry(line, line.count)));
		const empty = { console: 'Messages and errors from the page show here.', history: 'Pages you open show here.', bookmarks: 'Press the star in the address bar to keep a page here.' }[side];
		const errors = lines.filter(({ level }) => level === 'error');
		drawer.replaceChildren(el('div', { class: 'tabs', role: 'tablist' }, tab('console', 'Console'), tab('history', 'History'), tab('bookmarks', 'Bookmarks'), tool('close', 'Close', () => openSide())),
			list.children.length ? list : el('p', {}, empty),
			el('footer', {}, side === 'console' && errors.length > 0 && el('button', { class: 'primary', onclick: () => host.postMessage({ type: 'fix', url: state.url, text: errors.slice(-10).map(({ text }) => text).join('\n') }) }, 'Fix with PiPilot'),
				side === 'console' && lines.length > 0 && el('button', { onclick: () => { lines.length = 0; drawSide(); show(); } }, 'Clear'), side === 'history' && links.length > 0 && el('button', { onclick: () => host.postMessage({ type: 'forget' }) }, 'Clear history'),
				mode === 'page' && el('button', { onclick: () => site('inspect') }, 'Dev tools'), mode === 'page' && el('button', { onclick: () => host.postMessage({ type: 'outside', url: state.url }) }, 'Open outside')));
		if (side === 'console') list.scrollTop = list.scrollHeight;
	}
	let drawing;
	const drawSoon = () => { drawing ??= setTimeout(() => { drawing = undefined; show(); if (side === 'console') drawSide(); }, 120); };
	function log(level, text) {
		const last = lines.at(-1);
		if (last?.level === level && last.text === text) last.count++; else lines.push({ level, text, count: 1 });
		if (lines.length > 600) lines.splice(0, 200);
		drawSoon();
	}

	// --- find, point ---
	async function find(back) { const reply = await inPage({ action: 'find', text: findText.value, back }); const count = reply?.value?.count ?? 0; found.textContent = !findText.value ? '' : count ? `${count} ${count === 1 ? 'match' : 'matches'}` : 'No matches'; findText.focus(); }
	function openFind() { if (mode !== 'page') return; finder.hidden = false; site('bar'); findText.focus(); findText.select(); }
	function closeFind() { finder.hidden = true; found.textContent = ''; inPage({ action: 'find' }); site('focus'); }
	async function startPick() {
		picking = true; pick.setAttribute('aria-pressed', 'true');
		await inPage({ action: 'pick' }); site('focus');
		while (picking) {
			await new Promise(resolve => setTimeout(resolve, 150));
			const value = (await inPage({ action: 'picked' }))?.value;
			if (value?.waiting) continue;
			if (value?.selector && picking) host.postMessage({ type: 'picked', ...value });
			break;
		}
		picking = false; pick.setAttribute('aria-pressed', 'false');
	}
	function unpick() { picking = false; inPage({ action: 'unpick' }); }

	// --- PiPilot's own use of the page ---
	/** A picture of the page for the agent: a JPEG no larger than a model looks at, as it goes along with every later step. */
	const small = data => new Promise(resolve => {
		const picture = new Image();
		picture.onerror = () => resolve(data);
		picture.onload = () => {
			const scale = Math.min(1, 1400 / Math.max(picture.width, picture.height));
			const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(picture.width * scale), height: Math.round(picture.height * scale) });
			const context = canvas.getContext('2d');
			context.fillStyle = '#fff';
			context.fillRect(0, 0, canvas.width, canvas.height);
			context.drawImage(picture, 0, 0, canvas.width, canvas.height);
			resolve(canvas.toDataURL('image/jpeg', 0.82).split(',')[1] || data);
		};
		picture.src = `data:image/png;base64,${data}`;
	});
	const settled = async () => {
		const until = Date.now() + 15_000;
		await new Promise(resolve => setTimeout(resolve, 250));
		while (state.loading && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 120));
		await new Promise(resolve => setTimeout(resolve, 350));
	};
	async function use({ action, url, size: name, at, ...request }) {
		if (action === 'open') { if (name) setSize(name); if (url) load(url); await settled(); action = 'screen'; }
		if (mode !== 'page') return { error: stage.innerText.trim() || 'No page is open.' };
		if (at && web.test(state.url) && new URL(state.url).origin !== at) return { error: 'The page changed by itself. Look at the screen again.', url: state.url };
		if (action === 'console') return { url: state.url, text: lines.slice(-60).map(({ level, text, count }) => `${level}: ${text}${count > 1 ? ` (${count} times)` : ''}`).join('\n').slice(-8000) || 'The console is empty.' };
		if (action === 'picture') { const data = await ask('shot'); return data ? { url: state.url, picture: await small(data) } : { error: 'The page could not be captured.' }; }
		const before = lines.filter(({ level }) => level === 'error').length;
		if (action === 'back') site('back');
		else if (action === 'reload') site('reload');
		else if (action !== 'screen') { const done = await inPage({ action, ...request }); if (!done || done.error) return { error: done?.error ?? 'The page did not answer.', url: state.url }; }
		if (action !== 'screen') await settled();
		if (mode !== 'page') return { error: stage.innerText.trim() };
		const reply = await inPage({ action: 'screen' });
		const after = lines.filter(({ level }) => level === 'error').length;
		return reply?.value ? { url: state.url, text: reply.value + (after > before ? `\n\n${after - before} new console errors. Use action "console" to read them.` : '') } : { error: reply?.error ?? 'The page did not answer.', url: state.url };
	}

	const commands = { address: () => { site('bar'); address.focus(); address.select(); }, reload: again, find: openFind, back: () => site('back'), forward: () => site('forward'), in: () => setZoom(zoom + 0.1), out: () => setZoom(zoom - 0.1), actual: () => setZoom(1), send: () => { if (mode === 'page') { offering = !trayShown(); drawTray(); look(); } }, tools: () => mode === 'page' && site('inspect'), console: () => openSide(side === 'console' ? undefined : 'console') };
	const receive = {
		setup(message) { script = message.script; },
		library(message) { library = message.library; if (mode === 'home') home(); if (side && side !== 'console') drawSide(); show(); },
		servers(message) { servers = message.servers; if (mode === 'home') home(); },
		home, load: message => load(message.url), size: message => setSize(message.size), command: message => commands[message.name]?.(),
		say(message) { if (message.address) shown = address.value = message.address; say(message); if (message.focus) commands.address(); },
		async use(message) { host.postMessage({ type: 'used', id: message.id, value: await use(message.request) }); },
		// From the website.
		state(message) {
			const { url, title } = state;
			state = message;
			if (mode === 'page' && web.test(message.url)) { shown = message.url; if (document.activeElement !== address) address.value = shown; }
			if (mode === 'page' && !message.loading && web.test(message.url) && (url !== message.url || title !== message.title || !message.loading)) host.postMessage({ type: 'visit', url: message.url, title: message.title });
			if (mode === 'page' && !message.loading && OURS.test(message.url)) signIn();
			show();
		},
		async signIn({ code }) { await inPage({ action: 'signIn', code }); },
		loaded() { lines.length = 0; around = {}; drawSoon(); },
		free(message) { if (message.back) { returns = message.text?.endsWith('\n') ? 'write' : 'send'; offering = undefined; drawTray(); } useFree(message); },
		told: message => tell(message.text),
		over() { auto = false; },
		download(message) { if (message.path) { file = message.path; said = undefined; drawTray(); } else tell('The file could not be saved.'); },
		console: message => log(message.level, message.text),
		failed(message) { if (mode !== 'page') return; failedAt = message.url; say({ title: 'This page did not open', text: message.text, outside: web.test(message.url) && message.url }); },
		open: message => host.postMessage({ type: 'open', address: message.url }),
		focus() { address.blur(); },
		answer(message) { waiting.get(message.id)?.(message.value); },
	};
	addEventListener('message', ({ data }) => receive[data?.type]?.(data));
	setSize(size); drawSide(); show();
	host.postMessage({ type: 'ready' });
})();
