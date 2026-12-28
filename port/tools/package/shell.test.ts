// Commands of the agent on Windows. What a real cmd.exe does with them, port/tools/windows/try-shell.ps1 checks there.
import { expect, test } from 'bun:test';
import { chained, oneLine, plainErrors, windowsShell } from '../../../extensions/pipilot-engine/shell.mjs';

const where = { cwd: import.meta.dir, env: process.env as Record<string, string> };
const sh = (name: string, more = {}) => ({ name, file: () => '/bin/sh', args: (line: string) => ['-c', line], ...more });
const dead = { ...sh('dead'), args: () => ['-c', 'exit 255'] };

test('every line of a command runs, also in cmd.exe, which reads one', () => {
	expect(oneLine('npm run build')).toBe('npm run build');
	expect(oneLine('cd app\r\n# then\n\nnpm test')).toBe('cd app& npm test');
	expect(oneLine('npm run a && \\\n  npm run b')).toBe('npm run a && npm run b');
	expect(oneLine('npm run a &&\nnpm run b')).toBe('npm run a && npm run b');
	expect(oneLine('node -e "let a = 1;\n# b\nlet c"')).toBe('node -e "let a = 1; # b let c"');
});

test.skipIf(process.platform === 'win32')('a shell that does not answer gives way to one that does', async () => {
	const said: string[] = [];
	const run = windowsShell({ ways: [dead, sh('other', { note: 'Other shell.' })], log: (text: string) => said.push(text) });
	expect(await run('echo hi', where)).toEqual({ output: '[Other shell.]\nhi', exitCode: 0 });
	expect(await run('echo again; exit 3', where)).toEqual({ output: 'again', exitCode: 3 });
	expect(said).toEqual(['Commands run through other. dead: exit 255, no output.']);
	// A program's own 255 is its answer: it does not run twice.
	expect(await run('exit 255', where)).toEqual({ output: '', exitCode: 255 });
	expect(said.length).toBe(1);
	expect(await windowsShell({ ways: [sh('file', { toFile: true })] })('echo out; echo err >&2; exit 2', where)).toEqual({ output: 'out\nerr', exitCode: 2 });
});

test.skipIf(process.platform === 'win32')('with no shell that answers, the agent hears that nothing ran', async () => {
	const { output, exitCode } = await windowsShell({ ways: [dead, sh('gone', { file: () => undefined })] })('npm test', where);
	expect(exitCode).toBe(127);
	expect(output).toContain('nothing was run or checked');
	expect(output).toContain('dead: exit 255, no output. gone: not installed.');
});

test('PowerShell takes over when cmd.exe fails again and again, and only then', async () => {
	if (process.platform === 'win32') return;
	const make = () => { const said: string[] = []; return { said, run: windowsShell({ ways: [sh('cmd.exe'), sh('PowerShell', { note: 'Now PowerShell.' })], log: (text: string) => said.push(text) }) }; };
	const broken = make();
	const lost = "echo \"'foo' is not recognized as an internal or external command\"; exit 1";
	expect((await broken.run(lost, where)).output).not.toContain('PowerShell');
	expect((await broken.run(lost, where)).output).toContain('[Now PowerShell.]');
	expect(await broken.run('echo hi', where)).toEqual({ output: 'hi', exitCode: 0 });
	expect(broken.said).toEqual(['cmd.exe failed 2 times in a row, so commands run through PowerShell.']);
	// Tests that fail are not the shell's fault, until nothing works.
	const failing = make();
	for (const line of ['exit 1', 'exit 1', 'exit 1', 'echo fine', 'exit 1', 'exit 1', 'exit 1']) await failing.run(line, where);
	expect(failing.said).toEqual([]);
	await failing.run('exit 1', where);
	expect(failing.said.length).toBe(1);
});

test('commands joined for cmd.exe say the same in PowerShell', () => {
	expect(chained('npm test')).toBe('npm test');
	expect(chained('cd app && npm ci && npm test')).toBe('cd app; if ($?) { npm ci; if ($?) { npm test } }');
	expect(chained('npm test || echo "a && b"')).toBe('npm test; if (-not $?) { echo "a && b" }');
});

test('the errors of PowerShell are words, not XML', () => {
	const xml = '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><S S="Error">foo : not &lt;known&gt;_x000D__x000A_</S><S S="Error">At line:3_x000D__x000A_</S></Objs>';
	expect(plainErrors(`before\n${xml}`)).toBe('before\nfoo : not <known>\nAt line:3\n');
	expect(plainErrors('plain <S>')).toBe('plain <S>');
});
