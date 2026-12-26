// What goes to the cloud and how it comes back: the project as it is on disk, without what Git ignores and without files
// that look like secrets, and the changed files, merged with what the person did in the meantime.
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { pack, unpack } = require('./archive.js');

/** Names that hold keys more often than not. An example of one is meant to be shared. */
const looksSecret = file => {
	const name = file.split('/').pop().toLowerCase();
	if (/\.(example|sample|template|dist|defaults?)$/.test(name)) return false;
	return /^\.env(\.|$)/.test(name) || /\.(pem|key|p12|pfx|p8|jks|keystore|kdbx|tfvars)$/.test(name) || /^id_(rsa|dsa|ecdsa|ed25519)$/.test(name)
		|| ['.npmrc', '.netrc', '.pypirc', '.git-credentials', '.htpasswd', 'credentials.json', 'secrets.json', 'google-services.json', 'googleservice-info.plist'].includes(name) || /^(service[-_]?account|client[-_]secret).*\.json$/.test(name);
};

const git = (args, options = {}) => new Promise((resolve, reject) => {
	const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...env } = process.env;
	cp.execFile('git', args, { env: { ...env, GIT_TERMINAL_PROMPT: '0' }, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, ...options }, (error, out) => error ? reject(Object.assign(error, { out })) : resolve(out));
});

/** Secrets the project's own recording leaves out: they are offered to the person, never taken along unasked. */
async function hiddenSecrets(root) {
	const found = [];
	const look = async (folder, depth) => {
		for (const entry of await fs.promises.readdir(path.join(root, folder), { withFileTypes: true }).catch(() => [])) {
			const file = folder ? `${folder}/${entry.name}` : entry.name;
			if (entry.isDirectory() && depth < 4 && !/^(node_modules|\.git|dist|build|out|target|vendor|\.next|\.expo|\.shipvo)$/.test(entry.name)) await look(file, depth + 1);
			else if (entry.isFile() && /^\.env(\.|$)/.test(entry.name) && looksSecret(file)) found.push(file);
		}
	};
	await look('', 0);
	return found;
}

/** The recent history of the project's repository, without its settings: a remote's address can hold a password. */
async function history(root, folder) {
	if (!fs.existsSync(path.join(root, '.git'))) return [];
	const target = path.join(folder, 'git');
	try {
		await git(['clone', '-q', '--bare', '--depth', '50', '--template=', pathToFileURL(root).href, target]);
		await git(['--git-dir', target, 'config', '--remove-section', 'remote.origin']).catch(() => {});
		await git(['--git-dir', target, 'config', 'core.bare', 'false']);
		await git(['--git-dir', target, 'read-tree', 'HEAD']);
		// Git takes a folder without `refs` for no repository, and a clone keeps them all in one file.
		const head = (await git(['--git-dir', target, 'symbolic-ref', '-q', 'HEAD']).catch(() => 'refs/cloud/head')).toString().trim();
		await fs.promises.mkdir(path.dirname(path.join(target, head)), { recursive: true });
		await fs.promises.writeFile(path.join(target, head), await git(['--git-dir', target, 'rev-parse', 'HEAD']));
	} catch { return []; }
	const files = [];
	for (const entry of await fs.promises.readdir(target, { withFileTypes: true, recursive: true })) {
		if (!entry.isFile()) continue;
		const file = path.join(entry.parentPath, entry.name);
		files.push({ name: `project/.git/${path.relative(target, file).split(path.sep).join('/')}`, file });
	}
	return files;
}

/** Packs the project into `folder`. `files` are those of Changes.snapshot, `take` the secrets the person ticked. */
async function packProject({ root, folder, files, take, session, run, cancelled }) {
	const leftOut = [];
	const entries = [];
	for (const { path: file, link, run: executable, module: submodule } of files) {
		if (submodule || (looksSecret(file) && !take.includes(file))) { leftOut.push(submodule ? `${file}/` : file); continue; }
		const place = path.join(root, file);
		if (!link) { entries.push({ name: `project/${file}`, file: place, run: executable }); continue; }
		const to = await fs.promises.readlink(place).catch(() => undefined);
		// A link out of the project would be refused there, and mean nothing.
		if (to === undefined || path.isAbsolute(to) || path.relative(root, path.resolve(path.dirname(place), to)).startsWith('..')) leftOut.push(file);
		else entries.push({ name: `project/${file}`, link: to.split(path.sep).join('/') });
	}
	for (const file of take.filter(file => !files.some(entry => entry.path === file))) entries.push({ name: `project/${file}`, file: path.join(root, file) });
	entries.push(...await history(root, folder));
	if (session) entries.push({ name: `session/${session.id}.json`, data: session.data });
	entries.push({ name: 'run.json', data: JSON.stringify({ version: 1, ...run, leftOut }) });
	const archive = path.join(folder, 'project.tar.gz');
	return { archive, leftOut, ...await pack(archive, entries, cancelled) };
}

/** Where a changed file goes, or undefined when its name leads out of the project or into Git's own files. */
async function placeFor(root, file) {
	const parts = file.split('/');
	if (!file || /[\0\\:]/.test(file) || parts.some(part => !part || part === '.' || part === '..' || /^\.git$/i.test(part.replace(/[. ]+$/, '')) || /^git~\d+$/i.test(part))) return undefined;
	// A folder on the way may be a link to somewhere else.
	const real = await fs.promises.realpath(root);
	let at = real;
	for (const part of parts.slice(0, -1)) {
		at = path.join(at, part);
		const stat = await fs.promises.lstat(at).catch(() => undefined);
		if (!stat) break;
		if (!stat.isDirectory()) return undefined;
	}
	const place = path.join(real, ...parts);
	const stat = await fs.promises.lstat(place).catch(() => undefined);
	return stat && !stat.isFile() ? undefined : place;
}

const isText = data => !data.subarray(0, 8000).includes(0);
const beside = file => file.replace(/(\.[^./]+)?$/, '.cloud$1');

async function merge(folder, mine, base, theirs) {
	const names = [mine, base, theirs].map((data, i) => { const file = path.join(folder, `merge-${i}`); fs.writeFileSync(file, data); return file; });
	try { return { data: await git(['merge-file', '-p', '-L', 'Yours', '-L', 'Before', '-L', 'Cloud', ...names]), clean: true }; } catch (error) {
		// The exit code counts the places where both changed the same lines.
		if (error.code > 0 && error.code < 128 && error.out) return { data: error.out, clean: false };
		throw error;
	}
}

/**
 * Brings the changed files into the project. A file the person did not touch since is replaced, one they did is merged,
 * and nothing of theirs is ever dropped. `recorded(file)` is the file as it left.
 */
async function applyResult({ root, archive, recorded, folder }) {
	const files = unpack(archive);
	const listed = JSON.parse(files.get('result.json')?.data.toString() ?? 'null');
	if (listed?.version !== 1 || !Array.isArray(listed.changed)) throw new Error('The cloud sent changes this version cannot read. Update PiPilot IDE and try again.');
	const report = { changed: [], merged: [], conflicts: [], kept: [], beside: [], refused: [] };
	const read = place => fs.promises.readFile(place).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
	for (const { path: name, status } of listed.changed) {
		const file = String(name);
		const place = await placeFor(root, file);
		const theirs = files.get(`files/${file}`);
		if (!place || (status !== 'D' && !theirs)) { report.refused.push(file); continue; }
		const [base, mine] = [await recorded(file), await read(place)];
		const untouched = base === undefined ? mine === undefined : mine?.equals(base);
		if (status === 'D') {
			if (mine === undefined) continue;
			if (untouched) { await fs.promises.rm(place); report.changed.push(file); } else report.kept.push(file);
			continue;
		}
		if (mine?.equals(theirs.data)) continue;
		const write = async (to, data) => { await fs.promises.mkdir(path.dirname(to), { recursive: true }); await fs.promises.writeFile(to, data); if (theirs.run) await fs.promises.chmod(to, 0o755); };
		if (untouched) { await write(place, theirs.data); report.changed.push(file); continue; }
		if (mine === undefined || base === undefined || ![mine, base, theirs.data].every(isText)) {
			const other = await placeFor(root, beside(file));
			if (!other) { report.refused.push(file); continue; }
			await write(other, theirs.data);
			report.beside.push(beside(file));
			continue;
		}
		const { data, clean } = await merge(folder, mine, base, theirs.data);
		await write(place, data);
		report[clean ? 'merged' : 'conflicts'].push(file);
	}
	return { report, files };
}

const temporary = () => fs.promises.mkdtemp(path.join(os.tmpdir(), 'pipilot-cloud-'));
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

module.exports = { applyResult, hiddenSecrets, looksSecret, packProject, placeFor, sha256, temporary };
