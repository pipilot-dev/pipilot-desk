import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync, inflateSync } from 'node:zlib';
import { read } from '../../../extensions/builtin/pipilot/documents.js';
import { pdf } from '../../../extensions/builtin/pipilot/pdf.js';

const root = mkdtempSync(join(tmpdir(), 'documents-'));
function zip(files: Record<string, string>) {
	const parts: Buffer[] = [], list: Buffer[] = [];
	let at = 0;
	for (const [name, text] of Object.entries(files)) {
		const data = deflateRawSync(text), size = Buffer.byteLength(text);
		const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(8, 8); head.writeUInt16LE(name.length, 26);
		const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(size, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(at, 42);
		parts.push(head, Buffer.from(name), data); list.push(entry, Buffer.from(name)); at += 30 + name.length + data.length;
	}
	const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(at, 16);
	return Buffer.concat([...parts, ...list, end]);
}
const file = (name: string, data: string | Buffer) => { const path = join(root, name); writeFileSync(path, data); return path; };

test('Word, Excel and PowerPoint files are read as text', () => {
	const word = read(file('a.docx', zip({ 'word/document.xml': '<w:p><w:r><w:t>Fish &amp; chips</w:t></w:r></w:p><w:p><w:r><w:instrText>HYPERLINK</w:instrText><w:t xml:space="preserve">Two </w:t><w:tab/><w:t>&#x20AC;5</w:t></w:r></w:p>' })));
	expect(word).toMatchObject({ name: 'a.docx', office: true, text: 'Fish & chips\nTwo \t€5' });
	const sheet = read(file('a.xlsx', zip({ 'xl/sharedStrings.xml': '<si><t>Name</t></si><si><r><t>Pri</t></r><r><t>ce</t></r></si>', 'xl/worksheets/sheet1.xml': '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2"/><c r="C2"><v>4.5</v></c></row>' })));
	expect(sheet.text).toBe('Sheet 1\nName\t\tPrice\n\t\t4.5');
	const slides = read(file('a.pptx', zip({ 'ppt/slides/slide10.xml': '<a:p><a:t>Last</a:t></a:p>', 'ppt/slides/slide2.xml': '<a:p><a:t>First</a:t></a:p>' })));
	expect(slides.text).toBe('Slide 1\nFirst\n\nSlide 2\nLast');
});

test('PDFs and pictures go as files, text as text, and others are refused in words', () => {
	expect(read(file('a.pdf', '%PDF-1.7 x'))).toMatchObject({ type: 'application/pdf' });
	expect(read(file('a.png', 'x')).type).toBe('image/png');
	expect(read(file('a.csv', '\uFEFFa,b')).text).toBe('a,b');
	for (const [name, data] of [['a.exe', Buffer.from([77, 0, 1])], ['b.docx', 'nonsense'], ['empty.txt', ' ']] as const) expect(() => read(file(name, data))).toThrow(name);
});

test('a long text becomes a PDF with every letter of it', () => {
	const text = `Café “10 €”\n${'word '.repeat(60)}\n日本 🚀\n${'line\n'.repeat(200)}`;
	const file = pdf(text), raw = file.toString('latin1');
	expect(raw).toStartWith('%PDF-');
	const streams = [...raw.matchAll(/Length (\d+)\/Filter\/FlateDecode>>stream\n/g)].map(match => inflateSync(file.subarray(match.index! + match[0].length, match.index! + match[0].length + +match[1])).toString());
	const letters = new Map([...streams[0].matchAll(/^<(\w{4})> <(\w+)>$/gm)].map(([, code, utf16]) => [code, Buffer.from(utf16, 'hex').swap16().toString('utf16le')]));
	const western = new TextDecoder('windows-1252');
	const back = streams.slice(1).join('\n').split(' T*').map(line => [...line.matchAll(/\/(\w) 8\.8 Tf <(\w+)> Tj/g)].map(([, font, codes]) => font === 'W' ? western.decode(Buffer.from(codes, 'hex')) : codes.match(/.{4}/g)!.map(code => letters.get(code)).join('')).join('')).join('');
	expect(back).toBe(text.replaceAll('\n', ''));
	// Every object is where the table says.
	const table = raw.slice(raw.lastIndexOf('xref\n')).split('\n').slice(3).filter(line => / 00000 n $/.test(line));
	table.forEach((line, index) => expect(raw.slice(+line.slice(0, 10))).toStartWith(`${index + 1} 0 obj`));
	expect(raw).toContain('/Count 4/');
});
