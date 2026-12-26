// The .tar.gz that carries a project to the cloud and its changes back. Files are streamed, so a large project does not
// have to fit in memory, and what comes back is read as data only: nothing here writes where an archive says.
const crypto = require('node:crypto');
const fs = require('node:fs');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const zlib = require('node:zlib');

const BLOCK = 512;
const padding = size => Buffer.alloc((BLOCK - size % BLOCK) % BLOCK);

function header({ name, size, mode, type, link = '' }) {
	const block = Buffer.alloc(BLOCK);
	block.write(name, 0, 100);
	block.write(`${mode.toString(8).padStart(7, '0')}\0`, 100);
	block.write('0000000\0', 108);
	block.write('0000000\0', 116);
	block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
	block.write('00000000000\0', 136);
	block.write('        ', 148);
	block.write(type, 156);
	block.write(link, 157, 100);
	block.write('ustar\0' + '00', 257);
	block.write(`${block.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148);
	return block;
}

/** Long names, other alphabets and large files go in a record before the file (pax). */
function extended(fields) {
	const text = Object.entries(fields).map(([key, value]) => {
		const rest = ` ${key}=${value}\n`;
		let length = Buffer.byteLength(rest);
		// The length counts itself.
		while (length !== Buffer.byteLength(rest) + String(length).length) length = Buffer.byteLength(rest) + String(length).length;
		return `${length}${rest}`;
	}).join('');
	const data = Buffer.from(text);
	return Buffer.concat([header({ name: 'pax', size: data.length, mode: 0o644, type: 'x' }), data, padding(data.length)]);
}

const plain = text => Buffer.byteLength(text) <= 100 && /^[\x20-\x7e]*$/.test(text);
function* head(entry) {
	const fields = {};
	if (!plain(entry.name)) fields.path = entry.name;
	if (entry.link && !plain(entry.link)) fields.linkpath = entry.link;
	if (entry.size > 0o77777777777) fields.size = entry.size;
	if (Object.keys(fields).length) yield extended(fields);
	yield header({ ...entry, name: plain(entry.name) ? entry.name : 'file', link: entry.link && plain(entry.link) ? entry.link : '', size: fields.size ? 0 : entry.size });
}

/** Entries: { name, data } or { name, file, run?, link? }. A file that goes away or changes size meanwhile fails the pack. */
async function* tar(entries, cancelled) {
	for await (const { name, data, file, link, run } of entries) {
		if (cancelled?.()) throw new Error('Cancelled');
		if (link !== undefined) { yield* head({ name, link, size: 0, mode: 0o777, type: '2' }); continue; }
		const mode = run ? 0o755 : 0o644;
		if (data !== undefined) {
			const bytes = Buffer.from(data);
			yield* head({ name, size: bytes.length, mode, type: '0' });
			yield bytes;
			yield padding(bytes.length);
			continue;
		}
		const handle = await fs.promises.open(file, 'r');
		try {
			const { size } = await handle.stat();
			yield* head({ name, size, mode, type: '0' });
			let left = size;
			while (left > 0) {
				const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(Math.min(left, 1 << 18)));
				if (!bytesRead) throw new Error(`${name} changed while it was being packed. Try again.`);
				left -= bytesRead;
				yield buffer.subarray(0, bytesRead);
			}
			yield padding(size);
		} finally { await handle.close(); }
	}
	yield Buffer.alloc(BLOCK * 2);
}

/** Writes the archive and tells its size and hash. */
async function pack(target, entries, cancelled) {
	const hash = crypto.createHash('sha256');
	let bytes = 0;
	await pipeline(Readable.from(tar(entries, cancelled)), zlib.createGzip({ level: 6 }), async function* (source) {
		for await (const chunk of source) { hash.update(chunk); bytes += chunk.length; yield chunk; }
	}, fs.createWriteStream(target, { mode: 0o600 }));
	return { bytes, sha256: hash.digest('hex') };
}

/** The regular files of an archive as [name, { data, run }]. Links, devices and the rest are left out. */
function unpack(archive, most = 512 * 1024 * 1024) {
	const all = zlib.gunzipSync(archive, { maxOutputLength: most });
	const files = new Map();
	const text = (from, length) => { const part = all.subarray(from, from + length); const end = part.indexOf(0); return part.subarray(0, end < 0 ? length : end).toString(); };
	let next = {};
	for (let at = 0; at + BLOCK <= all.length && all[at] !== 0;) {
		const size = next.size !== undefined ? Number(next.size) : parseInt(text(at + 124, 12), 8) || 0;
		const type = String.fromCharCode(all[at + 156]);
		const start = at + BLOCK;
		if (!Number.isSafeInteger(size) || size < 0 || start + size > all.length) throw new Error('The archive is damaged.');
		const data = all.subarray(start, start + size);
		if (type === 'x') {
			next = {};
			for (let from = 0; from < data.length;) {
				const space = data.indexOf(32, from);
				const length = Number(data.subarray(from, space).toString());
				if (!(length > space - from)) throw new Error('The archive is damaged.');
				const record = data.subarray(space + 1, from + length - 1).toString();
				next[record.slice(0, record.indexOf('='))] = record.slice(record.indexOf('=') + 1);
				from += length;
			}
		} else if (type === 'L') next = { path: data.toString().replace(/\0+$/, '') };
		else {
			const prefix = text(at + 257, 5) === 'ustar' ? text(at + 345, 155) : '';
			const name = next.path ?? (prefix ? `${prefix}/${text(at, 100)}` : text(at, 100));
			if (type === '0' || type === '\0') files.set(name.replace(/^\.\//, ''), { data, run: (parseInt(text(at + 100, 8), 8) & 0o100) !== 0 });
			next = {};
		}
		at = start + size + padding(size).length;
	}
	return files;
}

module.exports = { pack, unpack };
