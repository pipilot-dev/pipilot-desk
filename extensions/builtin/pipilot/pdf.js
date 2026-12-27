// Text as a PDF, for what is too long for the free AI's message box: its file box takes pictures and PDFs only.
// Letters of the common Western set are drawn with a font every PDF reader has. Others are not drawn (their font would
// have to be in the file) but can be read and copied, which is what a model does with them.
const zlib = require('node:zlib');

const WIDE = 96, LINES = 68;
/** The letters of Windows-1252 that are not where Unicode has them. */
const WESTERN = new Map([...'€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'].map((letter, index) => [letter, [128, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140, 142, 145, 146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 158, 159][index]]));
const hex = (value, length) => value.toString(16).padStart(length, '0');
const byteOf = letter => { const code = letter.codePointAt(0); return code >= 32 && code < 127 || code >= 160 && code < 256 ? code : WESTERN.get(letter); };

/** Lines no wider than the page, broken between words where that works. */
function wrap(text) {
	return text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[\0-\x08\x0b-\x1f\x7f]/g, '').split('\n').flatMap(line => {
		let letters = [...line];
		const parts = [];
		while (letters.length > WIDE) {
			const space = letters.lastIndexOf(' ', WIDE);
			const at = space > WIDE / 2 ? space + 1 : WIDE;
			parts.push(letters.slice(0, at));
			letters = letters.slice(at);
		}
		return [...parts, letters];
	});
}

exports.pdf = text => {
	const others = new Map();
	const lines = wrap(text);
	const pages = [];
	for (let at = 0; at < lines.length; at += LINES) {
		pages.push(`BT 10.5 TL 40 796 Td\n${lines.slice(at, at + LINES).map(line => {
			// Runs of letters that one of the two fonts has.
			const runs = [];
			for (const letter of line) {
				const byte = byteOf(letter);
				const font = byte === undefined ? 'O' : 'W';
				let code = byte;
				if (code === undefined) { if (!others.has(letter)) others.set(letter, others.size + 1); code = others.get(letter); }
				if (runs.at(-1)?.font !== font) runs.push({ font, codes: '' });
				runs.at(-1).codes += hex(code, font === 'O' ? 4 : 2);
			}
			return `${runs.map(({ font, codes }) => `/${font} 8.8 Tf <${codes}> Tj`).join(' ')} T*`;
		}).join('\n')}\nET`);
	}
	const objects = [];
	const add = body => objects.push(body);
	const stream = data => { const packed = zlib.deflateSync(data); return Buffer.concat([Buffer.from(`<</Length ${packed.length}/Filter/FlateDecode>>stream\n`), packed, Buffer.from('\nendstream')]); };
	const first = 7;
	add('<</Type/Catalog/Pages 2 0 R>>');
	add(`<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, index) => `${first + index * 2} 0 R`).join(' ')}]/MediaBox[0 0 595 842]/Resources<</Font<</W 3 0 R/O 4 0 R>>>>>>`);
	add('<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>');
	add('<</Type/Font/Subtype/Type0/BaseFont/Other/Encoding/Identity-H/DescendantFonts[5 0 R]/ToUnicode 6 0 R>>');
	add('<</Type/Font/Subtype/CIDFontType2/BaseFont/Other/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/DW 600/FontDescriptor<</Type/FontDescriptor/FontName/Other/Flags 4/FontBBox[0 -200 1000 900]/ItalicAngle 0/Ascent 800/Descent -200/CapHeight 700/StemV 80>>>>');
	const map = [...others].map(([letter, code]) => `<${hex(code, 4)}> <${Buffer.from(letter, 'utf16le').swap16().toString('hex')}>`);
	const groups = [];
	for (let at = 0; at < map.length; at += 100) groups.push(`${Math.min(100, map.length - at)} beginbfchar\n${map.slice(at, at + 100).join('\n')}\nendbfchar`);
	add(stream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Other def /CMapType 2 def\n1 begincodespacerange <0000> <ffff> endcodespacerange\n${groups.join('\n')}\nendcmap CMapName currentdict /CMap defineresource pop end end`));
	for (const page of pages) { add(`<</Type/Page/Parent 2 0 R/Contents ${objects.length + 2} 0 R>>`); add(stream(page)); }
	const parts = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
	const places = [];
	let size = parts[0].length;
	for (const [index, body] of objects.entries()) {
		const part = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), Buffer.from(body), Buffer.from('\nendobj\n')]);
		places.push(size); size += part.length; parts.push(part);
	}
	parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.map(place => `${String(place).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${size}\n%%EOF\n`));
	return Buffer.concat(parts);
};
