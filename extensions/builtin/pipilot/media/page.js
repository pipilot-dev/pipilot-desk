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

	const target = ref => { const node = store.items.get(ref)?.deref(); if (!node?.isConnected) throw new Error(`There is no control ${ref ?? ''} on this page now. Look at the screen again.`); return node; };
	const mouse = (node, type) => { const box = node.getBoundingClientRect(); const init = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: /down$/.test(type) ? 1 : 0, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }; node.dispatchEvent(/^pointer/.test(type) ? new PointerEvent(type, { ...init, isPrimary: true, pointerId: 1, pointerType: 'mouse' }) : new MouseEvent(type, init)); };
	const key = (node, name) => ['keydown', 'keypress', 'keyup'].map(type => node.dispatchEvent(new KeyboardEvent(type, { key: name, code: name, keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true })))[0];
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
	};
	try { return JSON.stringify({ value: actions[request.action]?.(request) ?? null }); } catch (error) { return JSON.stringify({ error: error.message }); }
})
