// Runs inside the website a browser tab shows, in a world of its own where the engine has one. It reads the page for
// PiPilot, acts on it as a person would, finds text, and lets the person point at an element.
// The value of the script is a JSON text: browser.js calls `(this)(request)`.
(request => {
	const store = globalThis.__pipilot ??= { refs: new WeakMap(), items: new Map(), next: 1 };
	const CONTROLS = 'a[href],button,input:not([type=hidden]),select,textarea,summary,label[for],[contenteditable=""],[contenteditable=true],[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[role=combobox],[role=textbox],[onclick],[tabindex]:not([tabindex="-1"])';
	const clean = text => (text ?? '').replace(/\s+/g, ' ').trim();
	const short = (text, length = 120) => { const value = clean(text); return value.length > length ? `${value.slice(0, length)}…` : value; };
	const visible = node => { const box = node.getBoundingClientRect(); if (!box.width || !box.height) return false; const style = getComputedStyle(node); return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; };
	const refOf = node => { let ref = store.refs.get(node); if (!ref) { ref = `e${store.next++}`; store.refs.set(node, ref); store.items.set(ref, new WeakRef(node)); } return ref; };
	const nameOf = node => short(node.getAttribute('aria-label') || (node.getAttribute('aria-labelledby') ?? '').split(' ').map(id => id && document.getElementById(id)?.textContent).filter(Boolean).join(' ') || (node.labels?.length ? [...node.labels].map(label => label.textContent).join(' ') : '') || (/^(input|select|textarea)$/i.test(node.tagName) ? node.placeholder || node.name || (/^(submit|button|reset)$/.test(node.type) ? node.value : '') : node.innerText) || node.title || node.querySelector?.('img[alt]')?.alt || '');
	const kindOf = node => node.getAttribute('role') || { a: 'link', select: 'choice', textarea: 'text box', summary: 'button', label: 'label' }[node.localName] || (node.localName === 'input' ? { checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', reset: 'button', file: 'file', range: 'slider' }[node.type] ?? 'text box' : node.isContentEditable ? 'text box' : 'button');

	function screen() {
		const lines = [];
		let size = 0;
		const add = (line, depth) => { if (size > 14_000) return; const text = `${'  '.repeat(Math.min(depth, 6))}${line}`; size += text.length + 1; lines.push(text); };
		const walk = (node, depth) => {
			if (size > 14_000) return;
			if (node.nodeType === 3) { const text = short(node.data, 400); if (text) add(text, depth); return; }
			if (node.nodeType !== 1 || /^(script|style|noscript|template|svg|head)$/i.test(node.localName) || node.getAttribute('aria-hidden') === 'true') return;
			const shown = visible(node);
			// An element without a box of its own can hold ones that have it.
			if (!shown && getComputedStyle(node).display !== 'contents' && !node.children.length) return;
			if (!shown && getComputedStyle(node).display === 'none') return;
			if (shown && node.matches(CONTROLS)) {
				const secret = node.type === 'password';
				const value = node.localName === 'select' ? node.selectedOptions[0]?.textContent : /^(input|textarea)$/.test(node.localName) && !/^(checkbox|radio|submit|button|reset|file)$/.test(node.type) ? node.value : undefined;
				const notes = [value && `value ${secret ? '(hidden)' : JSON.stringify(short(value))}`, (node.checked || node.getAttribute('aria-checked') === 'true') && 'checked', (node.disabled || node.getAttribute('aria-disabled') === 'true') && 'disabled', node.getAttribute('aria-expanded') === 'true' && 'open', node.getAttribute('aria-selected') === 'true' && 'selected', document.activeElement === node && 'focused', node.localName === 'select' && `choices ${JSON.stringify([...node.options].slice(0, 12).map(option => short(option.textContent, 40)))}`].filter(Boolean);
				add(`${kindOf(node)} ${JSON.stringify(nameOf(node))} [ref=${refOf(node)}]${notes.length ? ` ${notes.join(', ')}` : ''}`, depth);
				if (!node.querySelector(CONTROLS)) return;
			}
			if (/^h[1-6]$/.test(node.localName) && shown) { add(`${'#'.repeat(+node.localName[1])} ${short(node.innerText, 200)}`, depth); if (!node.querySelector(CONTROLS)) return; }
			if (node.localName === 'img') { if (node.alt) add(`image ${JSON.stringify(short(node.alt))}`, depth); return; }
			if (node.localName === 'iframe') { add(`frame ${JSON.stringify(short(node.title || node.src))} (its content is not readable here)`, depth); return; }
			const inner = /^(nav|main|header|footer|aside|form|dialog|ul|ol|table|section|article)$/.test(node.localName);
			if (inner && shown && /^(nav|main|form|dialog)$/.test(node.localName)) add(`${node.localName}:`, depth);
			for (const child of (node.shadowRoot ?? node).childNodes) walk(child, inner ? depth + 1 : depth);
		};
		if (document.body) walk(document.body, 0);
		const more = document.documentElement.scrollHeight - scrollY - innerHeight;
		return `Page: ${document.title || '(no title)'}\nAddress: ${location.href}\nSize: ${innerWidth} x ${innerHeight}${scrollY > 4 ? `, scrolled ${Math.round(scrollY)} px down` : ''}${more > 4 ? `, ${Math.round(more)} px more below` : ''}\n\n${lines.join('\n') || '(nothing is shown yet)'}${size > 14_000 ? '\n… the page has more.' : ''}`;
	}

	/** A part of the page as Markdown, so code stays code when it reaches the chat. */
	function markdown(node) {
		if (node.nodeType === 3) return node.data.replace(/\s+/g, ' ');
		if (node.nodeType !== 1 || node.matches('button,svg,script,style,noscript,textarea,input,[role=button],[aria-hidden=true]') || getComputedStyle(node).display === 'none') return '';
		const name = node.localName;
		if (name === 'pre') {
			const code = node.querySelector('code') ?? node;
			const text = code.textContent.replace(/\n+$/, '');
			const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(([run]) => run.length + 1)));
			return `\n\n${fence}${/language-([\w+#-]+)/.exec(`${code.className} ${node.className}`)?.[1] ?? ''}\n${text}\n${fence}\n\n`;
		}
		if (name === 'code') return `\`${node.textContent}\``;
		if (name === 'br') return '\n';
		if (name === 'img') return '';
		if (name === 'tr') return `${[...node.children].map(cell => clean(cell.innerText)).join(' | ')}\n`;
		const inner = [...(node.shadowRoot ?? node).childNodes].map(markdown).join('');
		if (!inner.trim()) return inner && ' ';
		if (/^h[1-6]$/.test(name)) return `\n\n${'#'.repeat(+name[1])} ${inner.trim()}\n\n`;
		if (name === 'li') return `\n${node.parentElement?.localName === 'ol' ? `${[...node.parentElement.children].indexOf(node) + 1}.` : '-'} ${inner.trim().replace(/\n/g, '\n  ')}`;
		if (name === 'strong' || name === 'b') return `**${inner.trim()}**`;
		if (name === 'a' && /^https?:/.test(node.href)) return `[${inner.trim()}](${node.href})`;
		return /^(p|ul|ol|table|blockquote|section|article)$/.test(name) ? `\n\n${inner.trim()}\n\n` : /^(block|flex|grid|list-item)$/.test(getComputedStyle(node).display) ? `\n${inner.trim()}\n` : inner;
	}
	const written = node => markdown(node).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

	// --- an AI chat's page. Duck.ai marks the copy button of each message with whose it is. ---
	const MINE = '[data-copyairesponse=false]', ITS = '[data-copyairesponse]:not([data-copyairesponse=false])';
	/** The message a copy button belongs to: the nearest part around it that has text, and no other message. */
	function messageOf(mark) {
		for (let node = mark.parentElement; node && node !== document.body; node = node.parentElement) {
			if (node.querySelectorAll('[data-copyairesponse]').length > 1) return;
			if (node.querySelector('p,pre,li,h1,h2,h3,h4,table')) return node;
		}
	}
	/** What a message says, without the names of the buttons under it. */
	const wordsOf = node => [...node.querySelectorAll('button')].reverse().map(button => button.innerText.trim()).reduce((text, name) => name && text.endsWith(name) ? text.slice(0, -name.length).trim() : text, node.innerText.trim());
	const answers = () => [...document.querySelectorAll(ITS)].map(messageOf).filter(Boolean);
	function conversation() {
		const said = [...document.querySelectorAll('[data-copyairesponse]')].map(mark => [mark.matches(MINE) ? 'Me' : 'AI', messageOf(mark)]).filter(([, node]) => node);
		return said.length ? said.map(([who, node]) => `**${who}:** ${written(node)}`).join('\n\n') : written(document.querySelector('main,article,[role=main]') ?? document.body);
	}
	const chosen = () => { const field = document.activeElement; return /^(textarea|input)$/.test(field?.localName) && field.type !== 'password' && field.selectionEnd > field.selectionStart ? field.value.slice(field.selectionStart, field.selectionEnd) : String(getSelection() ?? ''); };
	/** The newest large pictures. */
	function pictures() {
		const seen = new Set();
		return [...document.images].filter(image => image.complete && image.naturalWidth >= 200 && image.naturalHeight >= 200 && image.getBoundingClientRect().width >= 90 && visible(image) && !/\.svg(\?|$)|^data:image\/svg/i.test(image.currentSrc) && !seen.has(image.currentSrc) && seen.add(image.currentSrc)).slice(-4).reverse();
	}
	/** The picture as a data URL, no wider than `most`; it throws when the picture is another site's. */
	function draw(image, most, type) {
		const scale = Math.min(1, most / Math.max(image.naturalWidth, image.naturalHeight));
		const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(image.naturalWidth * scale), height: Math.round(image.naturalHeight * scale) });
		canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
		return canvas.toDataURL(type, 0.8);
	}
	function thumb(image) {
		store.thumbs ??= new Map();
		const src = image.currentSrc;
		if (!store.thumbs.has(src)) { let small = ''; try { small = draw(image, 96, 'image/jpeg'); } catch { /* another site's picture: the bar shows an icon */ } store.thumbs.set(src, small); }
		return store.thumbs.get(src);
	}
	async function fetched(src) {
		const blob = await (await fetch(src)).blob();
		return new Promise((resolve, reject) => { const reader = Object.assign(new FileReader(), { onload: () => resolve(reader.result), onerror: () => reject(reader.error) }); reader.readAsDataURL(blob); });
	}

	const target = ref => { const node = store.items.get(ref)?.deref(); if (!node?.isConnected) throw new Error(`There is no control ${ref ?? ''} on this page now. Look at the screen again.`); return node; };
	const mouse = (node, type) => { const box = node.getBoundingClientRect(); const init = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: /down$/.test(type) ? 1 : 0, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }; node.dispatchEvent(/^pointer/.test(type) ? new PointerEvent(type, { ...init, isPrimary: true, pointerId: 1, pointerType: 'mouse' }) : new MouseEvent(type, init)); };
	const key = (node, name) => ['keydown', 'keypress', 'keyup'].map(type => node.dispatchEvent(new KeyboardEvent(type, { key: name, code: name, keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true })))[0];
	/** The chat's own send button, if it has one and it is ready. */
	const sendBox = () => [...document.querySelectorAll('button,[role=button]')].find(node => visible(node) && !node.disabled && /^(send|submit)$/i.test(clean(node.getAttribute('aria-label') || node.title || node.innerText)));
	const OURS = ['https://pipilot.dev', 'https://www.pipilot.dev', 'https://app.pipilot.dev'];
	const actions = {
		screen: () => screen(),
		tap({ ref }) {
			const node = target(ref);
			if (node.disabled) throw new Error('That control is disabled.');
			node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
			for (const type of ['pointerover', 'mouseover', 'pointerdown', 'mousedown']) mouse(node, type);
			node.focus?.({ preventScroll: true });
			for (const type of ['pointerup', 'mouseup']) mouse(node, type);
			node.click();
		},
		type({ ref, text = '', enter }) {
			const node = ref ? target(ref) : document.activeElement;
			if (!node || node === document.body) throw new Error('Say which control to type into.');
			node.scrollIntoView({ block: 'center', behavior: 'instant' });
			node.focus({ preventScroll: true });
			if (node.localName === 'select') {
				const option = [...node.options].find(option => clean(option.textContent).toLowerCase() === clean(text).toLowerCase() || option.value === text);
				if (!option) throw new Error(`There is no choice "${text}".`);
				node.value = option.value;
			} else if (node.isContentEditable) {
				getSelection().selectAllChildren(node);
				document.execCommand('insertText', false, text);
			} else {
				// The setter of the element's own class, so frameworks that wrap `value` see the change.
				const own = Object.getOwnPropertyDescriptor(node.localName === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value');
				if (!/^(input|textarea)$/.test(node.localName)) throw new Error('That control does not take text.');
				own.set.call(node, text);
			}
			if (!node.isContentEditable) node.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: text, inputType: 'insertText' }));
			node.dispatchEvent(new Event('change', { bubbles: true }));
			if (enter && key(node, 'Enter') && node.localName === 'input' && node.form) node.form.requestSubmit();
		},
		scroll({ ref, direction = 'down' }) {
			let node = ref ? target(ref) : undefined;
			while (node && node.scrollHeight <= node.clientHeight + 4 && node.scrollWidth <= node.clientWidth + 4) node = node.parentElement;
			const [x, y] = { up: [0, -0.8], down: [0, 0.8], left: [-0.8, 0], right: [0.8, 0] }[direction] ?? [0, 0.8];
			(node ?? window).scrollBy({ left: x * innerWidth, top: y * (node?.clientHeight || innerHeight), behavior: 'instant' });
		},
		// `window.find` selects the match and scrolls to it, in every engine.
		find({ text, back }) {
			if (!text) { getSelection()?.removeAllRanges(); return { count: 0 }; }
			const words = (document.body?.innerText ?? '').toLowerCase();
			const wanted = text.toLowerCase();
			let count = 0;
			for (let at = words.indexOf(wanted); at >= 0 && count < 1000; at = words.indexOf(wanted, at + wanted.length)) count++;
			const found = window.find(text, false, !!back, true, false, true, false);
			return { count: found ? Math.max(count, 1) : 0 };
		},
		pick() {
			store.stop?.();
			const box = document.createElement('div');
			box.style.cssText = 'all:initial;position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #f08a24;background:rgb(240 138 36/.16);border-radius:4px;display:none';
			const label = document.createElement('div');
			label.style.cssText = 'all:initial;position:absolute;left:-2px;bottom:100%;margin-bottom:4px;padding:3px 8px;border-radius:5px;background:#1b1917;color:#fff;font:600 12px system-ui,sans-serif;white-space:nowrap';
			box.append(label);
			document.documentElement.append(box);
			let node;
			const at = event => document.elementsFromPoint(event.clientX, event.clientY).find(found => found !== box && !box.contains(found));
			const over = event => { node = at(event); if (!node) return; const { x, y, width, height } = node.getBoundingClientRect(); Object.assign(box.style, { display: 'block', left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px`, boxSizing: 'border-box' }); label.style.bottom = y < 30 ? 'auto' : '100%'; label.textContent = `${name(node)}  ${Math.round(width)} × ${Math.round(height)}`; };
			const name = node => `${node.localName}${node.id ? `#${node.id}` : ''}${[...node.classList].slice(0, 2).map(one => `.${one}`).join('')}`;
			const path = node => { const parts = []; for (let one = node; one && one !== document.documentElement && parts.length < 4; one = one.parentElement) { parts.unshift(one.id ? `#${CSS.escape(one.id)}` : `${one.localName}${[...one.classList].slice(0, 2).map(each => `.${CSS.escape(each)}`).join('')}`); if (one.id) break; } return parts.join(' > '); };
			const block = event => { event.preventDefault(); event.stopImmediatePropagation(); };
			const take = event => { block(event); node = at(event) ?? node; if (node) { const copy = node.cloneNode(true); copy.querySelectorAll('script,style').forEach(one => one.remove()); [copy, ...copy.querySelectorAll('input')].forEach(one => one.removeAttribute('value')); store.picked = { selector: path(node), text: short(node.innerText, 300), html: copy.outerHTML.slice(0, 900), url: location.href }; } store.stop(); };
			const leave = event => { if (event.key === 'Escape') { block(event); store.picked = { cancelled: true }; store.stop(); } };
			const listeners = [['mousemove', over], ['click', take], ['mousedown', block], ['mouseup', block], ['pointerdown', block], ['pointerup', block], ['keydown', leave]];
			for (const [type, listener] of listeners) addEventListener(type, listener, true);
			store.picked = undefined;
			store.stop = () => { for (const [type, listener] of listeners) removeEventListener(type, listener, true); box.remove(); store.stop = undefined; };
			store.picking = true;
		},
		picked() { const value = store.picked; store.picked = undefined; return value ?? { waiting: !!store.stop }; },
		unpick() { store.stop?.(); },
		/** What of this page can go to the chat now. */
		look() {
			const answer = answers().at(-1);
			return { selection: short(chosen(), 60), answer: answer && short(answer.innerText, 60), writing: [...document.querySelectorAll('button')].some(button => visible(button) && /^stop\b/i.test(clean(button.getAttribute('aria-label') || button.innerText))), stamp: answer && `${answers().length}:${answer.textContent.length}`, chat: document.querySelectorAll('[data-copyairesponse]').length > 2, pictures: pictures().map(image => ({ src: image.currentSrc, thumb: thumb(image) })) };
		},
		take({ what }) {
			const answer = what === 'answer' && answers().at(-1);
			const text = what === 'selection' ? chosen().trim() : what === 'answer' ? answer && written(answer) : conversation();
			if (what === 'answer' && text) {
				// What the person asked for it: the message before.
				const all = [...document.querySelectorAll('[data-copyairesponse]')];
				const asked = all.slice(0, all.indexOf(all.filter(mark => mark.matches(ITS) && messageOf(mark)).at(-1))).filter(mark => mark.matches(MINE)).map(messageOf).filter(Boolean).at(-1);
				return { text: text.slice(0, 200_000), question: asked && wordsOf(asked), size: all.map(messageOf).reduce((sum, node) => sum + (node?.textContent.length ?? 0), 0) };
			}
			return text ? { text: text.slice(0, 60_000) } : null;
		},
		// Reading a picture can take a while: `grabbed` has it once it is there.
		grab({ src }) {
			const image = [...document.images].find(one => one.currentSrc === src);
			store.grabbed = undefined;
			let drawn;
			try { drawn = image && draw(image, 4096, 'image/png'); } catch { /* another site's picture */ }
			if (drawn) store.grabbed = { data: drawn }; else fetched(src).then(data => { store.grabbed = { data }; }, () => { store.grabbed = { failed: true }; });
		},
		grabbed() { return store.grabbed ?? { waiting: true }; },
		/** Presses the first button that carries one of these names. */
		press({ names }) {
			const button = [...document.querySelectorAll('button,a[href],[role=button]')].find(node => names.some(name => clean(node.innerText || node.textContent).toLowerCase().startsWith(name)));
			button?.click();
			return { done: !!button };
		},
		/** Files for the page's own file box come in parts, as base64. */
		part({ index, start, data }) { store.parts ??= []; if (start) store.parts[index] = []; store.parts[index].push(data); },
		attach({ files }) {
			const box = [...document.querySelectorAll('input[type=file]')].find(node => !node.disabled && files.every(({ type }) => !node.accept || node.accept.split(',').some(one => one.trim() === type || one.trim() === `${type.split('/')[0]}/*`)));
			if (!box) return { done: false };
			const list = new DataTransfer();
			for (const [index, { name, type }] of files.entries()) list.items.add(new File([Uint8Array.from(atob(store.parts[index].join('')), char => char.charCodeAt(0))], name, { type }));
			store.parts = undefined;
			box.files = list.files;
			for (const type of ['input', 'change']) box.dispatchEvent(new Event(type, { bubbles: true }));
			return { done: true };
		},
		/** Whether this is PiPilot's website with nobody signed in. */
		signedOut: () => OURS.includes(location.origin) && typeof window.pipilotSignIn === 'function' && !Object.keys(localStorage).some(name => /^sb-.+-auth-token$/.test(name)),
		/** Signs the person in there. The page may have changed since it was asked, so its address is looked at again. */
		signIn({ code }) { if (!actions.signedOut()) return false; window.pipilotSignIn(code); return true; },
		/** Puts text in the page's message box and sends it: no round waits for the person to press send. */
		fill({ text, first }) {
			const box = [...document.querySelectorAll('textarea,[contenteditable=""],[contenteditable=true]')].find(node => !node.disabled && visible(node));
			if (!box) return { done: false };
			if (text) { actions.type({ ref: refOf(box), text: first ? text + (/^\[PiPilot/.test(box.value) ? '' : box.value ?? '') : (box.value ?? '') + text }); box.scrollTop = box.scrollHeight; }
			return { done: true, sent: !!sendBox() };
		},
		/** Whether a message went out: the page shows it, or answers. `boxed` says there is text in the message box. */
		went({ text, before = 0 }) {
			const box = [...document.querySelectorAll('textarea,[contenteditable=""],[contenteditable=true]')].find(node => !node.disabled && visible(node));
			const mine = document.querySelectorAll(MINE).length;
			return { mine, boxed: !!(box?.value ?? box?.textContent ?? '').trim(), went: mine > before || actions.look().writing || clean(document.body.innerText).includes(clean(text).slice(0, 60)) };
		},
		/** Sends what is in the message box: its own button when there is one, Enter otherwise. `done` says the text went out. */
		send() {
			const box = [...document.querySelectorAll('textarea,[contenteditable=""],[contenteditable=true]')].find(node => !node.disabled && visible(node) && clean(node.value ?? node.textContent));
			if (!box) return { done: false };
			// Still text in the box after the try: it did not go out yet (the send button may still be disabled), so the caller keeps trying.
			const sent = () => !(box.value ?? box.textContent ?? '').trim() || !!document.querySelector(`${ITS} [data-answer-status-id], [data-answer-status-id] ${MINE}`);
			const button = sendBox();
			if (button) { button.click(); return { done: sent() }; }
			box.focus({ preventScroll: true });
			key(box, 'Enter');
			if (box.localName === 'textarea' && box.form) box.form.requestSubmit();
			return { done: sent() };
		},
	};
	try { return JSON.stringify({ value: actions[request.action]?.(request) ?? null }); } catch (error) { return JSON.stringify({ error: error.message }); }
})
