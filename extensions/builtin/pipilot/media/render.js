// Drawing helpers for the chat: elements, icons, Markdown, code colours and line changes. Everything the model writes
// becomes text nodes, never HTML.
'use strict';
/** el('div', { class: 'x', onclick }, ...children) */
const el = (tag, props = {}, ...children) => {
	const node = document.createElement(tag);
	for (const [key, value] of Object.entries(props)) key.startsWith('on') ? value && node.addEventListener(key.slice(2), value) : value !== undefined && value !== false && node.setAttribute(key, value === true ? '' : value);
	node.append(...children.flat().filter(child => child !== undefined && child !== null && child !== false));
	return node;
};

const ICONS = {
	plus: 'M8 3v10M3 8h10', up: 'M8 13V3.5M3.8 7.6 8 3.4l4.2 4.2', chevron: 'm4.5 6.5 3.5 3.5 3.5-3.5', right: 'm6 4.5 3.5 3.5L6 11.5', check: 'm3.5 8.4 3 3 6-6.6', close: 'm4.5 4.5 7 7M11.5 4.5l-7 7',
	copy: 'M5.5 5.5h7v7h-7zM3.5 10.5v-7h7', insert: 'M8 3v7.5M4.8 7.6 8 10.8l3.2-3.2M3.5 13h9', edit: 'm3 13 .6-2.8 7-7 2.2 2.2-7 7z', retry: 'M12.8 8a4.8 4.8 0 1 1-1.5-3.5M12.8 2.8v2.4h-2.4',
	file: 'M4 2.5h5l3 3v8H4zM9 2.5v3h3', folder: 'M2.5 4h4l1.2 1.5h5.8v7h-11z', image: 'M2.5 3.5h11v9h-11zm0 7 3-3 3 3 1.8-1.8 3.2 3.2M10.3 6.2h.01', at: 'M10.4 8a2.4 2.4 0 1 1-4.8 0 2.4 2.4 0 0 1 4.8 0Zm0 0v.8c0 1 .6 1.6 1.4 1.6S13.2 9.700 13.200 8A5.200 5.200 0 1 0 11 12.250',
	search: 'M11 7A4 4 0 1 1 3 7a4 4 0 0 1 8 0Zm-1.200 2.800 3.200 3.200', terminal: 'm3.500 5 3 3-3 3M8 11.500h4.500', phone: 'M5 2h6v12H5zM7.300 12h1.400', globe: 'M13.500 8a5.500 5.500 0 1 1-11 0 5.500 5.500 0 0 1 11 0ZM2.700 8h10.600M8 2.500c3.200 3.400 3.200 7.600 0 11-3.200-3.400-3.200-7.600 0-11Z',
	spark: 'M8 2.500 9.400 6.600 13.500 8 9.400 9.400 8 13.500 6.600 9.400 2.500 8l4.100-1.400z', map: 'm2.500 4 3.700-1.500 3.600 1.500 3.700-1.500V12l-3.700 1.500L6.200 12l-3.700 1.500zM6.200 2.500V12M9.800 4v9.500', question: 'M5.800 6.200a2.200 2.200 0 1 1 3.300 1.900c-.8.4-1.100.8-1.100 1.600M8 12h.01', infinity: 'M8 8c-1.400-2-2.500-2.700-3.700-2.700a2.700 2.700 0 0 0 0 5.400C5.500 10.700 6.600 10 8 8Zm0 0c1.400 2 2.500 2.700 3.700 2.700a2.700 2.700 0 0 0 0-5.400C10.500 5.300 9.400 6 8 8Z',
	box: 'M8 2 13.500 5v6L8 14l-5.500-3V5zM2.500 5 8 8l5.500-3M8 8v6', gear: 'M2.500 5h4.500M11 5h2.500M2.500 11H5M9 11h4.500M11 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 11a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
	clock: 'M13.500 8a5.500 5.500 0 1 1-11 0 5.500 5.500 0 0 1 11 0ZM8 4.800V8l2.200 1.400', tab: 'M2.500 3.500h11v9h-11zm0 3h11M6.500 3.500v3', side: 'M2.500 3.500h11v9h-11zm7 0v9', computer: 'M2.500 3h11v7.500h-11zM5.500 13h5M8 10.500V13', shield: 'M8 2.500 12.500 4v4c0 2.800-1.900 4.700-4.500 5.500C5.400 12.700 3.500 10.800 3.500 8V4z', bolt: 'M9 2 3.800 9H8l-1 5 5.200-7H8z', cloud: 'M4.600 12a2.600 2.600 0 0 1-.2-5.200 3.700 3.700 0 0 1 7.100.7A2.300 2.300 0 0 1 11.300 12z', list: 'M6 4.500h7M6 8h7M6 11.500h7M3 4.500h.01M3 8h.01M3 11.500h.01', undo: 'M3 6.500h6.500a3.200 3.200 0 0 1 0 6.400H6M5.600 3.900 3 6.500l2.600 2.600', code: 'm5.500 4.500-3.500 3.500 3.500 3.500M10.500 4.500l3.500 3.500-3.500 3.500',
};
function icon(name, size = 16) {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	for (const [key, value] of Object.entries({ viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.35, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, value);
	const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	path.setAttribute('d', ICONS[name] ?? ICONS.spark);
	svg.append(path);
	return svg;
}

// Enough colour to read code by, for any C-like, script, markup or shell language.
const WORDS = /^(?:abstract|as|async|await|break|case|catch|class|const|continue|def|default|defer|delete|do|elif|else|enum|except|export|extends|finally|fn|for|from|func|function|go|if|impl|implements|import|in|interface|is|lambda|let|loop|match|mod|mut|new|not|of|or|and|package|pass|private|protected|pub|public|raise|return|self|static|struct|super|switch|this|throw|trait|try|type|typeof|use|var|void|where|while|with|yield|select|insert|update|create|table|null|nil|none|undefined|true|false|then|fi|done|echo|sudo)$/i;
function paint(code, language = '') {
	const hash = /^(py|python|sh|bash|shell|zsh|rb|ruby|ya?ml|toml|dockerfile|r|perl|ini|env|powershell|ps1)?$/i.test(language);
	const token = new RegExp(String.raw`(\/\*[\s\S]*?(?:\*\/|$)|<!--[\s\S]*?(?:-->|$)|(?<![:\w])\/\/[^\n]*${hash ? '|(?<=^|\\s)#[^\\n]*' : ''})|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\x60(?:\\.|[^\x60\\])*\x60)|(\b\d[\w.]*\b|#[\da-fA-F]{3,8}\b)|([A-Za-z_$][\w$-]*)(\s*\()?`, 'gm');
	const parts = [];
	let at = 0;
	for (const match of code.matchAll(token)) {
		const [all, comment, string, number, word, call] = match;
		const kind = comment ? 'c' : string ? 's' : number ? 'n' : WORDS.test(word) ? 'k' : call ? 'f' : undefined;
		if (!kind) continue;
		const text = word ?? all;
		if (match.index > at) parts.push(code.slice(at, match.index));
		parts.push(el('span', { class: `t-${kind}` }, text));
		at = match.index + text.length;
	}
	parts.push(code.slice(at));
	return parts;
}

/** The changed lines between two texts, with what they share at both ends left out. */
function lineChanges(from = '', to = '') {
	const split = text => text ? text.replace(/\n$/, '').split('\n') : [];
	const [a, b] = [split(from), split(to)];
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let end = 0;
	while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
	return [
		...a.slice(Math.max(0, start - 2), start).map(text => [' ', text]),
		...a.slice(start, a.length - end).map(text => ['-', text]),
		...b.slice(start, b.length - end).map(text => ['+', text]),
		...a.slice(a.length - end, a.length - end + 2).map(text => [' ', text]),
	];
}
const languageOf = file => /\.(\w+)$/.exec(file ?? '')?.[1] ?? '';
function diff(lines, language, limit = 400) {
	const body = el('div', { class: 'diff' });
	for (const [sign, text] of lines.slice(0, limit)) body.append(el('div', { class: sign === '+' ? 'ins' : sign === '-' ? 'del' : 'same' }, el('i', {}, sign), el('span', {}, ...paint(text || ' ', language))));
	if (lines.length > limit) body.append(el('div', { class: 'same' }, el('i'), `${lines.length - limit} more lines`));
	return body;
}

/** Text with code, bold, links and @files. `act` has openExternal(url) and openFile(path). */
function inline(text, act) {
	return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|(?<![*\w])\*[^*\s][^*\n]*\*(?!\w)|\[[^\]\n]+\]\(https?:[^)\s]+\)|https?:\/\/[^\s)<>]+[^\s)<>.,;:!?]|(?<![\w@/])@[\w.-]+(?:\/[\w.@()[\]-]+)*\/?)/).filter(Boolean).map(part => {
		if (/^`.+`$/s.test(part)) {
			const code = part.slice(1, -1);
			return /^[\w@.()[\]-]+(\/[\w@.()[\]-]+)*\.\w{1,8}$/.test(code) ? el('button', { class: 'path', title: `Open ${code}`, onclick: () => act.openFile(code) }, code) : el('code', {}, code);
		}
		if (/^\*\*.+\*\*$/s.test(part)) return el('strong', {}, ...inline(part.slice(2, -2), act));
		if (/^\*[^*].*\*$/s.test(part)) return el('em', {}, part.slice(1, -1));
		if (/^@[\w.-]*[./]/.test(part)) return el('button', { class: 'path', title: `Open ${part.slice(1)}`, onclick: () => act.openFile(part.slice(1)) }, icon(part.endsWith('/') ? 'folder' : 'file', 13), part.slice(1));
		const link = /^\[([^\]]+)\]\((https?:[^)]+)\)$/.exec(part) ?? (/^https?:\/\//.test(part) ? [, part, part] : undefined);
		return link ? el('a', { href: '#', title: link[2], onclick: event => { event.preventDefault(); act.openExternal(link[2]); } }, link[1]) : part;
	});
}

function codeBlock(code, language, act) {
	const copy = el('button', { title: 'Copy', onclick: () => { act.copy(code); copy.replaceChildren(icon('check', 14), 'Copied'); setTimeout(() => copy.replaceChildren(icon('copy', 14), 'Copy'), 1400); } }, icon('copy', 14), 'Copy');
	return el('figure', { class: 'code' }, el('figcaption', {}, el('span', {}, language || 'text'), copy, el('button', { title: 'Insert at the cursor', onclick: () => act.insert(code) }, icon('insert', 14), 'Insert')), el('pre', {}, el('code', {}, ...paint(code, language))));
}

function markdown(node, text, act) {
	const out = [];
	for (const chunk of text.split(/(^ {0,3}```[^\n]*(?:\n[\s\S]*?(?:^ {0,3}```[ \t]*$|$(?![\s\S]))|$))/m)) {
		const fence = /^ {0,3}```([\w+#.-]*)[^\n]*\n?/.exec(chunk);
		if (fence) { out.push(codeBlock(chunk.slice(fence[0].length).replace(/\n? {0,3}```[ \t]*$/, ''), fence[1], act)); continue; }
		const lines = chunk.split('\n');
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			if (!line.trim()) continue;
			const heading = /^(#{1,6})\s+(.*)/.exec(line);
			if (heading) { out.push(el(heading[1].length < 3 ? 'h2' : 'h3', {}, ...inline(heading[2], act))); continue; }
			if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(el('hr')); continue; }
			if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? '')) {
				const row = (source, tag) => el('tr', {}, ...source.trim().replace(/^\||\|$/g, '').split('|').map(cell => el(tag, {}, ...inline(cell.trim(), act))));
				const body = el('tbody');
				const table = el('table', {}, el('thead', {}, row(line, 'th')), body);
				for (i += 2; /^\s*\|/.test(lines[i] ?? ''); i++) body.append(row(lines[i], 'td'));
				i--;
				out.push(el('div', { class: 'scroll' }, table));
				continue;
			}
			const item = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(.*)/;
			if (item.test(line)) {
				const root = { indent: -1, node: el('div') };
				const stack = [root];
				for (; i < lines.length; i++) {
					const match = item.exec(lines[i]);
					if (!match) {
						if (/^\s{2,}\S/.test(lines[i]) && stack.at(-1).last) { stack.at(-1).last.append(' ', ...inline(lines[i].trim(), act)); continue; }
						if (!lines[i].trim() && item.test(lines[i + 1] ?? '')) continue;
						break;
					}
					const indent = match[1].length;
					while (stack.length > 1 && indent < stack.at(-1).indent) stack.pop();
					if (indent > stack.at(-1).indent) {
						const list = el(match[2] ? 'ul' : 'ol', { start: match[3] && match[3] !== '1' ? match[3] : undefined });
						(stack.at(-1).last ?? stack.at(-1).node).append(list);
						stack.push({ indent, node: list });
					}
					const box = /^\[([ xX])\]\s+(.*)/.exec(match[4]);
					const entry = el('li', { class: box ? (box[1] === ' ' ? 'todo' : 'todo done') : undefined }, ...inline(box ? box[2] : match[4], act));
					stack.at(-1).node.append(entry);
					stack.at(-1).last = entry;
				}
				i--;
				out.push(...root.node.childNodes);
				continue;
			}
			if (/^\s*>/.test(line)) {
				const quote = [];
				for (; /^\s*>/.test(lines[i] ?? ''); i++) quote.push(lines[i].replace(/^\s*>\s?/, ''));
				i--;
				const block = el('blockquote');
				markdown(block, quote.join('\n'), act);
				out.push(block);
				continue;
			}
			const paragraph = [line];
			while (lines[i + 1]?.trim() && !/^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\|)/.test(lines[i + 1])) paragraph.push(lines[++i]);
			out.push(el('p', {}, ...inline(paragraph.join('\n'), act)));
		}
	}
	node.replaceChildren(...out);
}
