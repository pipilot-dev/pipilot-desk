const cp = require('node:child_process'), fs = require('node:fs'), path = require('node:path');
const root = process.argv[2];
process.stdin.on('data', () => {});
const spawnIt = (file, args, options) => new Promise(done => {
	const at = Date.now();
	let output = '';
	const end = code => done({ code, ms: Date.now() - at, output: output.slice(0, 400) });
	try {
		const child = cp.spawn(file, args, { cwd: root, env: { ...process.env }, windowsHide: true, ...options });
		const timer = setTimeout(() => { output += '[too long]'; child.kill(); end('timeout'); }, 40_000);
		child.stdout?.on('data', data => { output += data; });
		child.stderr?.on('data', data => { output += data; });
		child.on('error', error => { clearTimeout(timer); output += error.message; end('error'); });
		child.on('close', code => { clearTimeout(timer); end(code); });
	} catch (error) { output += error.message; end('threw'); }
});
const cmd = (line, options) => spawnIt('cmd.exe', ['/d', '/s', '/c', line], options);
const COMMANDS = ['echo hi', 'cd', 'node -v', 'npm --version', 'npm run typecheck', 'npm run typecheck 2>&1', 'cd /d "%CD%" && npm run typecheck', 'dir', 'git --version', 'echo "a b" && echo done', 'node -e "console.log(1 + 1)"', 'ls -la', 'echo one\necho two', 'npm test 2>&1 | tail -20', 'node -e "process.exit(3)"', `cd ${root} && node -v`, `cd "${root}" && node -v`];
(async () => {
	const result = { exec: process.execPath, root, cwd: process.cwd(), bun: process.versions.bun, comspec: process.env.ComSpec, path: process.env.PATH ?? process.env.Path, runs: {} };
	const save = () => fs.writeFileSync(process.env.SHELL_TRY_OUT, JSON.stringify(result, null, 1));
	const add = async (name, run) => { result.runs[name] = await run; save(); };
	for (const line of COMMANDS) {
		await add(`as now: ${line}`, cmd(line));
		await add(`whole line: ${line}`, spawnIt('cmd.exe', ['/d', '/s', '/c', `"${line}"`], { windowsVerbatimArguments: true }));
	}
	for (const [name, options] of Object.entries({ 'console shown': { windowsHide: false }, 'no input': { stdio: ['ignore', 'pipe', 'pipe'] }, 'detached': { detached: true } })) for (const line of ['echo hi', 'npm --version']) await add(`${name}: ${line}`, cmd(line, options));
	for (const line of ['echo hi', 'npm --version']) await add(`powershell: ${line}`, spawnIt('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', line]));
	const { windowsShell } = await import(require('node:url').pathToFileURL(path.join(__dirname, '../../../../extensions/pipilot-engine/shell.mjs')).href);
	const dead = { name: 'a dead shell', file: () => process.execPath, args: () => ['-e', 'process.exit(255)'], options: {} };
	result.log = [];
	const log = text => { result.log.push(text); };
	const { WAYS } = await import(require('node:url').pathToFileURL(path.join(__dirname, '../../../../extensions/pipilot-engine/shell.mjs')).href);
	const where = { cwd: root, env: { ...process.env } };
	const asked = async (name, run, line, more) => { const at = Date.now(); const { output, exitCode } = await run(line, { ...where, ...more }); await add(`${name}: ${line}`, { code: exitCode, ms: Date.now() - at, output: output.slice(0, 600) }); };
	const own = windowsShell({ log });
	for (const line of [...COMMANDS, 'exit 255', 'echo a > made.txt\ntype made.txt\ndel made.txt', 'set A=1\nnode -p "process.env.A + 2"']) await asked('own', own, line);
	await asked('own', own, 'ping -n 30 127.0.0.1', { timeoutMs: 2000 });
	for (const [index, way] of WAYS.entries()) if (index) { const run = windowsShell({ ways: [dead, way], log }); for (const line of ['npm run typecheck', 'cd . && npm run typecheck && node -v', 'node -e "console.log(1 + 1)"', 'node -e "process.exit(3)"', 'nosuchprogram', 'echo one\necho two']) await asked(way.name, run, line); }
	const tired = windowsShell({ log });
	for (const line of ['nosuchprogram', 'nosuchprogram', 'npm run typecheck', 'Get-Location']) await asked('tired', tired, line);
	await asked('none', windowsShell({ ways: [dead], log }), 'echo hi');
	result.done = true; save();
})();
