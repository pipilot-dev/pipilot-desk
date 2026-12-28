// Commands of the agent on Windows. What a real cmd.exe does with them, port/tools/windows/try-shell.ps1 checks there.
import { expect, test } from 'bun:test';
import { oneLine, windowsShell } from '../../../extensions/pipilot-engine/shell.mjs';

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
