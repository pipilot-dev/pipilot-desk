// Commands on Windows. The SDK hands cmd.exe a line whose quotes Node wrote for a C program: cmd reads them otherwise,
// so `node -e "a b"` breaks and an exit code gets lost. Here the line goes as it is. On some computers cmd.exe answers
// nothing at all, or fails again and again: PowerShell then takes over, with its rule against scripts lifted for the
// commands it runs (`-ExecutionPolicy Bypass`), and nowhere else.
import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const cmdPath = () => process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\cmd.exe');
const cmd = { name: 'cmd.exe', file: cmdPath, args: line => ['/d', '/s', '/c', `"${oneLine(line)}"`], options: { windowsVerbatimArguments: true } };
const gitBash = () => [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean).map(dir => path.join(dir, 'Git\\bin\\bash.exe')).find(file => fs.existsSync(file));
export const WAYS = [
	cmd,
	{ ...cmd, name: 'cmd.exe, through a file', toFile: true },
	{ name: 'PowerShell', file: () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'), args: line => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(`$ProgressPreference='SilentlyContinue'\n[Console]::OutputEncoding=[Text.Encoding]::UTF8\n${chained(line)}\nif ($LASTEXITCODE) { exit $LASTEXITCODE } elseif (-not $?) { exit 1 }`, 'utf16le').toString('base64')], note: 'cmd.exe does not work well on this computer, so commands now run in Windows PowerShell 5.1. Write them for PowerShell.' },
	{ name: 'Git Bash', file: gitBash, args: line => ['-c', line], note: 'cmd.exe does not answer on this computer, so commands run in Git Bash. Write them for bash.' },
];

/** cmd.exe runs the first line only: the others follow it with `&`, which goes on after a failure as a shell script does. */
export function oneLine(command) {
	let line = '', quoted = false;
	for (const part of command.replace(/\r\n?/g, '\n').split('\n')) {
		if (!quoted && /^\s*(#.*)?$/.test(part)) continue;
		const goesOn = /[\\^]$/.test(line) && !quoted;
		line = !line ? part : quoted ? `${line} ${part}` : goesOn ? `${line.slice(0, -1).trimEnd()} ${part.trim()}` : /(&&|\|\||[|&(])\s*$/.test(line) ? `${line} ${part.trim()}` : `${line}& ${part.trim()}`;
		quoted = (line.match(/"/g)?.length ?? 0) % 2 === 1;
	}
	return line;
}

/** Windows PowerShell has no `&&` and `||`: a line with them says the same with `$?`. */
export function chained(command) {
	return command.split('\n').map(line => {
		const parts = [''], joins = [];
		let quote;
		for (let at = 0; at < line.length; at++) {
			const c = line[at], two = line.slice(at, at + 2);
			if (quote) { if (c === quote) quote = undefined; } else if (c === '"' || c === "'") quote = c;
			if (!quote && (two === '&&' || two === '||')) { joins.push(two); parts.push(''); at++; } else parts[parts.length - 1] += c;
		}
		if (!joins.length || quote || parts.some(part => !part.trim())) return line;
		return parts[0].trim() + joins.map((join, index) => `; if (${join === '&&' ? '$?' : '-not $?'}) { ${parts[index + 1].trim()}`).join('') + ' }'.repeat(joins.length);
	}).join('\n');
}

/** Windows PowerShell writes its errors as XML when a program reads them: the words of it. */
export function plainErrors(output) {
	return output.replace(/#< CLIXML\s*(<Objs[\s\S]*?<\/Objs>)?/g, (_, xml = '') => [...xml.matchAll(/<S S="(?:Error|Warning)">([\s\S]*?)<\/S>/g)]
		.map(([, text]) => text.replace(/_x([0-9A-F]{4})_/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))).join('')
		.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/\r\n/g, '\n'));
}

/** What cmd.exe says when it could not run a line, unlike a program that ran and failed. */
const NOT_RUN = /is not recognized as an internal or external command|was unexpected at this time|syntax (of the command )?is incorrect|input line is too long|\[failed to start /i;

function start(way, line, { cwd, env, timeoutMs }) {
	const file = way.file();
	if (!file) return Promise.resolve({ missing: true, output: '', exitCode: 127 });
	return new Promise(resolve => {
		let output = '', timer, held, child, over = false;
		const told = way.toFile && path.join(os.tmpdir(), `pipilot-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`);
		const finish = exitCode => {
			if (over) return;
			over = true;
			clearTimeout(timer);
			if (held !== undefined) { fs.closeSync(held); try { output = fs.readFileSync(told, 'utf8') + output; fs.rmSync(told, { force: true }); } catch { /* a program it left running still writes there */ } }
			resolve({ output: plainErrors(output).trimEnd(), exitCode });
		};
		try {
			if (told) held = fs.openSync(told, 'w');
			child = cp.spawn(file, way.args(line), { cwd, env, windowsHide: true, ...way.options, stdio: told ? ['ignore', held, held] : ['ignore', 'pipe', 'pipe'] });
		} catch (error) { output = `[failed to start ${way.name}: ${error.message}]`; finish(127); return; }
		child.stdout?.on('data', data => { output += data; });
		child.stderr?.on('data', data => { output += data; });
		child.on('error', error => { output += `\n[failed to start ${way.name}: ${error.message}]`; finish(127); });
		child.on(told ? 'exit' : 'close', code => finish(code ?? 1));
		timer = setTimeout(() => {
			output += `\n[command timed out after ${timeoutMs}ms]`;
			// The shell alone would leave what it started running.
			try { cp.spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill()); } catch { child.kill(); }
			finish(124);
		}, timeoutMs);
	});
}

/** Runs commands with the first way that answers. `ways` and `log` are for the tests and the IDE's output. */
export function windowsShell({ ways = WAYS, log = () => {} } = {}) {
	let chosen, told, missed = 0, failed = 0, stay = false;
	const answers = async (way, where) => { const reply = await start(way, 'echo pipilot-shell', { ...where, timeoutMs: 15_000 }); return { ok: reply.output.includes('pipilot-shell'), way, ...reply }; };
	async function choose(where) {
		const tried = [];
		for (const way of ways) {
			const reply = await answers(way, where);
			if (reply.ok) { if (tried.length) log(`Commands run through ${way.name}. ${tried.join(' ')}`); return way; }
			tried.push(`${way.name}: ${reply.missing ? 'not installed' : `exit ${reply.exitCode}, ${reply.output ? JSON.stringify(reply.output.slice(0, 200)) : 'no output'}`}.`);
		}
		log(`No shell answers. ${tried.join(' ')}`);
		throw new Error(`No shell on this computer runs commands for PiPilot, so nothing was run or checked. ${tried.join(' ')} The folder is ${where.cwd}.`);
	}
	return async (command, { cwd, env, timeoutMs = 120_000 }) => {
		const where = { cwd, env };
		chosen ??= choose(where);
		let way;
		try { way = await chosen; } catch (error) { chosen = undefined; return { output: error.message, exitCode: 127 }; }
		let result = await start(way, command, { ...where, timeoutMs });
		// It said nothing and failed: a shell that stopped answering ran nothing, so another may run the command.
		if (result.exitCode === 255 && !result.output && !(await answers(way, where)).ok) {
			chosen = choose(where);
			try { way = await chosen; } catch (error) { chosen = undefined; return { output: error.message, exitCode: 127 }; }
			result = await start(way, command, { ...where, timeoutMs });
		}
		// Again and again: two lines it could not run, or four failures, in a row. PowerShell runs the next ones.
		failed = result.exitCode ? failed + 1 : 0;
		missed = result.exitCode && (NOT_RUN.test(result.output) || [255, 9009].includes(result.exitCode)) ? missed + 1 : 0;
		const next = ways.find(other => other.name === 'PowerShell');
		if (!stay && next && /^cmd/.test(way.name) && (missed >= 2 || failed >= 4)) {
			stay = true;
			if ((await answers(next, where)).ok) {
				chosen = Promise.resolve(next); told = next;
				log(`cmd.exe failed ${failed} times in a row, so commands run through PowerShell.`);
				result.output += `\n[${next.note}]`;
			}
		}
		if (way.note && told !== way) { told = way; result.output = `[${way.note}]\n${result.output}`; }
		return result;
	};
}
