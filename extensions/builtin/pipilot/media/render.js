// Drawing helpers for the Welcome tab, the browser's toolbar and its start page: elements and icons.
'use strict';
/** el('div', { class: 'x', onclick }, ...children) */
const el = (tag, props = {}, ...children) => {
	const node = document.createElement(tag);
	for (const [key, value] of Object.entries(props)) key.startsWith('on') ? value && node.addEventListener(key.slice(2), value) : value !== undefined && value !== false && node.setAttribute(key, value === true ? '' : value);
	node.append(...children.flat().filter(child => child !== undefined && child !== null && child !== false));
	return node;
};

const ICONS = {
	phone: 'M5 2h6v12H5zM7.300 12h1.400',
	plus: 'M8 3v10M3 8h10',
	up: 'M8 13V3.5M3.8 7.6 8 3.4l4.2 4.2',
	chevron: 'm4.5 6.5 3.5 3.5 3.5-3.5',
	close: 'm4.5 4.5 7 7M11.5 4.5l-7 7',
	retry: 'M12.8 8a4.8 4.8 0 1 1-1.5-3.5M12.8 2.8v2.4h-2.4',
	spark: 'M8 2.500 9.400 6.600 13.500 8 9.400 9.400 8 13.500 6.600 9.400 2.500 8l4.100-1.400z',
	clock: 'M13.500 8a5.500 5.500 0 1 1-11 0 5.500 5.500 0 0 1 11 0ZM8 4.800V8l2.200 1.400',
	tab: 'M2.500 3.500h11v9h-11zm0 3h11M6.500 3.500v3',
	side: 'M2.500 3.500h11v9h-11zm7 0v9',
	check: 'm3.500 8.400 3 3 6-6.600',
	right: 'M3 8h9.500M8.700 4.200 12.500 8l-3.800 3.800',
	left: 'M13 8H3.500M7.300 4.200 3.500 8l3.800 3.800',
	globe: 'M13.500 8a5.500 5.500 0 1 1-11 0 5.500 5.500 0 0 1 11 0ZM2.700 8h10.600M8 2.500c3.200 3.400 3.200 7.600 0 11-3.200-3.400-3.200-7.600 0-11Z',
	bolt: 'M9 2 3.800 9H8l-1 5 5.200-7H8z',
	cloud: 'M4.600 12a2.600 2.600 0 0 1-.2-5.200 3.700 3.700 0 0 1 7.100.7A2.300 2.300 0 0 1 11.300 12z',
	clip: 'm13 7.300-5.300 5.300a3.100 3.100 0 0 1-4.400-4.400l5.600-5.600a2.100 2.100 0 0 1 3 3l-5.600 5.500a1 1 0 0 1-1.500-1.500l5-4.900',
	folder: 'M2.500 4h4l1.200 1.500h5.800v7h-11z',
	branch: 'M5 3.500v9M5 9.500c0-2 6-1.500 6-4M6.300 3.200a1.300 1.300 0 1 1-2.600 0 1.300 1.300 0 0 1 2.600 0ZM6.300 12.800a1.300 1.300 0 1 1-2.600 0 1.300 1.300 0 0 1 2.600 0ZM12.300 4.200a1.300 1.300 0 1 1-2.600 0 1.300 1.300 0 0 1 2.600 0Z',
	shield: 'M8 2.500 12.500 4v4c0 2.800-1.900 4.700-4.500 5.500C5.400 12.700 3.500 10.800 3.500 8V4z',
	terminal: 'm3.500 5 3 3-3 3M8 11.500h4.500',
	code: 'm5.500 4.500-3.500 3.500 3.500 3.500M10.500 4.500l3.500 3.500-3.500 3.500',
};
function icon(name, size = 16) {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	for (const [key, value] of Object.entries({ viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.35, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
	const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', ICONS[name] ?? ICONS.spark);
	svg.append(path);
	return svg;
}

// A stylesheet can fail to load when the page opens beside another that closes, and leaves the page bare: asked again.
addEventListener('load', () => {
	const check = (link, left) => {
		if (link.sheet || !left) return;
		const fresh = el('link', { rel: 'stylesheet', href: `${link.href.split('?')[0]}?again=${left}` });
		fresh.addEventListener('error', () => setTimeout(check, 300, fresh, left - 1));
		link.replaceWith(fresh);
	};
	for (const link of document.querySelectorAll('link[rel=stylesheet]')) check(link, 5);
});
