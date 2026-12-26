// Drawing helpers for the browser's toolbar and start page: elements and icons.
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
};
function icon(name, size = 16) {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	for (const [key, value] of Object.entries({ viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.35, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
	const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', ICONS[name] ?? ICONS.spark);
	svg.append(path);
	return svg;
}
