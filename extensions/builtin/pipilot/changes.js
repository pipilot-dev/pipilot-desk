// What the agent changed since the person's last review: view it, keep it or undo it.
// The folder is recorded as a Git tree in the extension's own storage before a prompt runs, so files changed by commands
// count as well as edits. The project's own repository, index and history are never touched.
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

module.exports = class Changes {
	constructor(root, storage) {
		this.root = root;
		this.dir = path.join(storage, 'checkpoints', crypto.createHash('sha256').update(root).digest('hex').slice(0, 16));
		this.queue = Promise.resolve();
	}
	git(args, encoding = 'utf8') {
		const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...env } = process.env;
		return new Promise((resolve, reject) => cp.execFile('git', ['--git-dir', this.dir, '--work-tree', this.root, '-c', 'core.autocrlf=false', '-c', 'core.quotepath=false', '-c', 'core.hooksPath=/dev/null', ...args],
			{ cwd: this.root, env, encoding, maxBuffer: 256 * 1024 * 1024 }, (error, out) => error ? reject(error) : resolve(out)));
	}
	/** One Git command at a time: two would fight over the index. */
	next(work) { const result = this.queue.then(work); this.queue = result.catch(() => {}); return result; }
	async tree() {
		if (!fs.existsSync(path.join(this.dir, 'HEAD'))) {
			fs.mkdirSync(this.dir, { recursive: true });
			await this.git(['init', '-q']);
		}
		// Ignored files (node_modules, builds, .env where it is ignored) are left out, as in the project's own Git.
		fs.mkdirSync(path.join(this.dir, 'info'), { recursive: true });
		fs.writeFileSync(path.join(this.dir, 'info/exclude'), 'node_modules/\n.git/\n.shipvo/\n.env\n.env.*\n!.env.example\n!.env.sample\n!.env.template\n');
		await this.git(['add', '-A', '--ignore-errors', '.']);
		return (await this.git(['write-tree'])).trim();
	}
	/** Records the folder unless changes are still waiting for review: those keep their first state. */
	begin() { return this.next(async () => { if (!this.base || !this.files?.length) { this.base = await this.tree(); this.files = []; } }); }
	/** The files that differ from the recorded state. */
	list() {
		return this.next(async () => {
			if (!this.base) return [];
			this.after = await this.tree();
			const parts = (await this.git(['diff-tree', '-r', '-z', '--no-renames', '--name-status', this.base, this.after])).split('\0');
			const files = [];
			for (let i = 0; i + 1 < parts.length; i += 2) files.push({ status: parts[i], path: parts[i + 1] });
			return this.files = files;
		});
	}
	/** Records the folder for a run in the cloud and holds on to it until `forget`: what comes back is compared with it. */
	snapshot(name) {
		return this.next(async () => {
			const tree = await this.tree();
			const commit = (await this.git(['-c', 'user.name=PiPilot', '-c', 'user.email=ide@localhost', 'commit-tree', '-m', name, tree])).trim();
			await this.git(['update-ref', `refs/cloud/${name}`, commit]);
			const files = (await this.git(['ls-tree', '-r', '-l', '-z', tree])).split('\0').filter(Boolean).map(line => {
				const [, mode, type, , size, file] = /^(\d+) (\w+) (\w+) +(\S+)\t(.*)$/s.exec(line);
				return { path: file, size: Number(size) || 0, link: mode === '120000', run: mode === '100755', module: type === 'commit' };
			});
			return { tree, files };
		});
	}
	/** A file as `snapshot` recorded it, or undefined when there was none. */
	recorded(name, file) { return this.git(['cat-file', 'blob', `refs/cloud/${name}:${file}`], 'buffer').catch(() => undefined); }
	rename(from, to) { return this.next(async () => { await this.git(['update-ref', `refs/cloud/${to}`, `refs/cloud/${from}`]); await this.git(['update-ref', '-d', `refs/cloud/${from}`]); }); }
	forget(name) { return this.next(() => this.git(['update-ref', '-d', `refs/cloud/${name}`]).catch(() => {})); }
	before(file) { return this.git(['show', `${this.base}:${file}`]).catch(() => ''); }
	keep() { return this.next(async () => { this.base = undefined; this.files = []; }); }
	/** Puts the files back. One the person edited after the agent finished is left alone and returned. */
	undo(only) {
		return this.next(async () => {
			const now = await this.tree();
			const edited = new Set((await this.git(['diff-tree', '-r', '-z', '--no-renames', '--name-only', this.after, now])).split('\0'));
			const skipped = [];
			for (const { status, path: file } of this.files.filter(entry => !only || entry.path === only)) {
				if (edited.has(file)) { skipped.push(file); continue; }
				const target = path.join(this.root, file);
				if (status === 'A') { fs.rmSync(target, { force: true }); continue; }
				await this.git(['restore', `--source=${this.base}`, '--worktree', '--', `:(literal)${file}`]);
			}
			this.files = this.files.filter(entry => skipped.includes(entry.path) || (only && entry.path !== only));
			if (!this.files.length) this.base = undefined;
			return skipped;
		});
	}
};
