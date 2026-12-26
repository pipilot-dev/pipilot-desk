'use strict';
(() => {
	const host = acquireVsCodeApi();
	const SIZES = { desktop: ['Full width'], tablet: ['Tablet, 820 × 1180', 820, 1180, 18], phone: ['Phone, 390 × 844', 390, 844, 34] };
	const GLYPH = { desktop: 'M2 3.500h12v7.500H2zM6 13.500h4', tablet: 'M3.500 2h9v12h-9zM7.300 12h1.400', phone: 'M5 2h6v12H5zM7.300 12h1.400' };
	const drawn = path => { const svg = icon('spark', 17); svg.firstChild.setAttribute('d', path); return svg; };
	let url = '';
	const address = el('input', { type: 'text', inputmode: 'url', placeholder: 'Enter an address, such as localhost:3000', 'aria-label': 'Address', spellcheck: 'false', autocomplete: 'off', onfocus: () => address.select() });
	const sizes = Object.entries(SIZES).map(([name, [title]]) => el('button', { title, 'aria-label': title, 'aria-pressed': 'false', 'data-size': name, onclick: () => size(name) }, drawn(GLYPH[name])));
	const stage = el('div', { id: 'stage' });
	const bar = el('header', {},
		el('button', { title: 'Reload', 'aria-label': 'Reload', onclick: () => url && load(url) }, icon('retry', 17)),
		el('form', { onsubmit: event => { event.preventDefault(); address.blur(); host.postMessage({ type: 'go', address: address.value }); } }, address),
		...sizes, el('button', { title: 'Open in your browser', 'aria-label': 'Open in your browser', onclick: () => host.postMessage({ type: 'outside', url }) }, drawn('M9.500 2.500h4v4M13.500 2.500 7.500 8.500M12 9.500v4H2.500V4h4')));
	document.body.append(bar, stage);
	function size(name) {
		const [, width, height, radius] = SIZES[name];
		stage.classList.toggle('sized', !!width);
		// WebKit can leave the page's old picture around a frame that shrank: laying the stage out anew repaints it all.
		stage.style.display = 'none'; void stage.offsetHeight; requestAnimationFrame(() => { stage.style.display = ''; });
		if (width) for (const [key, value] of [['--w', width], ['--h', height], ['--r', radius]]) stage.style.setProperty(key, `${value}px`);
		for (const button of sizes) button.setAttribute('aria-pressed', String(button.dataset.size === name));
		host.setState({ size: name });
	}
	function load(next) { url = next; address.value = next; stage.replaceChildren(el('iframe', { src: next, title: 'Page', allow: 'clipboard-read; clipboard-write; camera; microphone; geolocation' })); }
	function say({ title, text, busy, outside }) { stage.replaceChildren(el('main', {}, busy && el('i'), el('h1', {}, title), text && el('p', {}, text), outside && el('button', { onclick: () => host.postMessage({ type: 'outside', url: outside }) }, 'Open in your browser'))); }
	addEventListener('message', ({ data }) => {
		if (data.size) size(data.size);
		if (data.type === 'load') load(data.url);
		if (data.type === 'say') { if (data.address) address.value = data.address; say(data); if (data.focus) address.focus(); }
	});
	size(host.getState()?.size ?? 'desktop');
	host.postMessage({ type: 'ready' });
})();
