// What the person attaches, as something a model can read: text files as they are, and the words of Word, Excel and
// PowerPoint files, which are ZIP archives of XML. PDFs and pictures go as files.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const LARGEST = 25 * 1024 * 1024, MOST = 200_000;
const PICTURES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

/** The archive's files whose names match, by name. A damaged archive throws. */
function unzip(zip, wanted) {
	let end = zip.length - 22;
	while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
	if (end < 0) throw new Error('The file is damaged');
	const files = {};
	let at = zip.readUInt32LE(end + 16), room = LARGEST * 2;
	for (let left = zip.readUInt16LE(end + 10); left > 0 && zip.readUInt32LE(at) === 0x02014b50; left--) {
		const [method, size, name, extra, comment, start] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32), zip.readUInt32LE(at + 42)];
		const file = zip.toString('utf8', at + 46, at + 46 + name);
		if (wanted.test(file)) {
			const from = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
			const data = zip.subarray(from, from + size);
			// A small archive can hold an enormous file: more than there is room for throws.
			const text = method ? zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, room) }) : data;
			room -= text.length;
			files[file] = text.toString('utf8');
		}
		at += 46 + name + extra + comment;
	}
	return files;
}
const plain = xml => xml.replace(/<[^>]*>/g, '').replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, code, name) => name ? { lt: '<', gt: '>', amp: '&', quot: '"', apos: '\'' }[name] ?? all : String.fromCodePoint(Math.min(0x10ffff, hex ? parseInt(hex, 16) : +code)));
/** The text runs of a part, with the ends of its paragraphs as line ends. */
const runs = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}:t(?: [^>]*)?>([^<]*)</${tag}:t>|</${tag}:p>|<${tag}:(?:br|cr)\\b[^>]*>|<${tag}:tab/>|</${tag}:tc>`, 'g'))].map(([all, text]) => text !== undefined ? plain(text) : /tab|:tc/.test(all) ? '\t' : '\n').join('').replace(/\n\t/g, '\t').replace(/\n{3,}/g, '\n\n').trim();
const inOrder = files => Object.keys(files).sort((a, b) => parseInt(/\d+(?=\.xml)/.exec(a), 10) - parseInt(/\d+(?=\.xml)/.exec(b), 10));
const OFFICE = {
	'.docx': zip => runs(unzip(zip, /^word\/document\.xml$/)['word/document.xml'] ?? '', 'w'),
	'.pptx'(zip) { const slides = unzip(zip, /^ppt\/slides\/slide\d+\.xml$/); return inOrder(slides).map((name, index) => `Slide ${index + 1}\n${runs(slides[name], 'a')}`).join('\n\n'); },
	'.xlsx'(zip) {
		const files = unzip(zip, /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/);
		const { 'xl/sharedStrings.xml': shared = '', ...sheets } = files;
		const words = [...shared.matchAll(/<si>([\s\S]*?)<\/si>/g)].map(([, item]) => plain(item));
		const column = letters => [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
		return inOrder(sheets).map((name, index) => `Sheet ${index + 1}\n${[...sheets[name].matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map(([, row]) => {
			const cells = [];
			for (const [, about, inner = ''] of row.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
				const value = /<v>([^<]*)<\/v>/.exec(inner)?.[1];
				const place = Math.min(500, column(/r="([A-Z]+)/.exec(about)?.[1] ?? 'A'));
				cells[place] = / t="s"/.test(about) ? words[+value] : / t="inlineStr"/.test(about) ? plain(inner) : plain(value ?? '');
			}
			return Array.from(cells, cell => cell ?? '').join('\t');
		}).join('\n')}`).join('\n\n');
	},
};

/** `{ name, picture }`, `{ name, pdf }` (with their bytes) or `{ name, text, office }`; it throws, in words for the person, for any other file. */
function read(file) {
	const name = path.basename(file), kind = path.extname(file).toLowerCase();
	const about = fs.statSync(file);
	if (!about.isFile()) throw new Error(`${name} is not a file`);
	if (about.size > LARGEST) throw new Error(`${name} is larger than 25 MB`);
	const bytes = fs.readFileSync(file);
	if (PICTURES[kind]) return { name, type: PICTURES[kind], picture: bytes };
	if (bytes.subarray(0, 1024).includes('%PDF-')) return { name, type: 'application/pdf', pdf: bytes };
	let text;
	if (OFFICE[kind]) { try { text = OFFICE[kind](bytes); } catch { throw new Error(`${name} could not be read. Save it again, or as a PDF`); } }
	else {
		const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
		text = bytes.toString(utf16 ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '');
		if (text.includes('\0') || text.includes('\uFFFD')) throw new Error(`${name} is not a kind of file PiPilot can read. A PDF, a picture or a text file works`);
	}
	if (!text.trim()) throw new Error(`${name} has no text in it`);
	return { name, office: !!OFFICE[kind], text: text.length > MOST ? `${text.slice(0, MOST)}\n(the rest is left out)` : text };
}
module.exports = { read };
