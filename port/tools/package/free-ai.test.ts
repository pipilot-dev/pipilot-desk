// The free AI's answers as steps of PiPilot's agent: what is read, and what is refused.
import { afterAll, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { LIMIT, prompt, results, questionOf, steps, wordsOf } = createRequire(import.meta.url)('../../../extensions/builtin/pipilot/free-ai.js');
const base = mkdtempSync(join(tmpdir(), 'pipilot-free-'));
const root = join(base, 'project');
afterAll(() => rmSync(base, { recursive: true }));
beforeEach(() => { rmSync(root, { recursive: true, force: true }); mkdirSync(join(root, 'src'), { recursive: true }); writeFileSync(join(root, 'src/a.js'), 'let a = 1;\nlet b = 2;\n'); writeFileSync(join(root, 'win.txt'), 'one\r\ntwo\r\n'); });
const block = (text: string, language = '') => `\`\`\`${language}\n${text}\n\`\`\`\n`;
const pair = (old: string, now: string) => `<<<<<<< SEARCH\n${old}=======\n${now}>>>>>>> REPLACE`;

const tools = new Map([['preview', 'mcp__ide__preview'], ['grep', 'grep']]);

test('an answer becomes calls of the agent\'s tools, in order', () => {
	const { calls, problems } = steps(root, `I do it.\n${block('// pipilot:file src/new.js\nlet n;', 'js')}${block(`pipilot:edit ./src/a.js\n${pair('let a = 1;\n', 'let a = 5;\n')}`)}${block(`pipilot:edit src/a.js\n${pair('let a = 5;\n', 'let a = 6;\n')}`)}${block('pipilot:run\n$ npm test\n# a note\nnpm run build')}${block('pipilot:read\n- `src/a.js`\nwin.txt 2-9')}${block('pipilot:tool preview\n{"action":"open"}')}${block('pipilot:delete win.txt')}`, tools);
	expect(problems).toEqual([]);
	expect(calls.map(({ name, input }) => [name, input])).toEqual([
		['write_file', { path: 'src/new.js', content: 'let n;\n' }],
		['read_file', { path: 'src/a.js', limit: 1 }],
		['multi_edit', { path: 'src/a.js', edits: [{ old_string: 'let a = 1;\n', new_string: 'let a = 5;\n' }] }],
		['multi_edit', { path: 'src/a.js', edits: [{ old_string: 'let a = 5;\n', new_string: 'let a = 6;\n' }] }],
		['bash', { command: 'npm test && npm run build' }],
		['read_file', { path: 'src/a.js' }],
		['read_file', { path: 'win.txt', offset: 2, limit: 8 }],
		['mcp__ide__preview', { action: 'open' }],
		['delete_file', { path: 'win.txt' }],
	]);
	expect(calls.filter(({ quiet }) => quiet).length).toBe(1);
	expect(wordsOf(`Hi.\n${block('pipilot:run\nls')}${block('kept')}Bye.`)).toBe('Hi.\n\n```\nkept\n```\nBye.');
});

test('lines whose spaces or line ends differ are still found, and line ends stay', () => {
	const { calls } = steps(root, block(`pipilot:edit win.txt\n${pair('two  \n', 'three\n')}`));
	expect(calls.at(-1)).toMatchObject({ name: 'write_file', input: { content: 'one\r\nthree\r\n' } });
});

test('what cannot be done is said, and nothing leaves the project', () => {
	symlinkSync(base, join(root, 'out'));
	writeFileSync(join(root, 'twice.js'), 'x\ny\nx\n');
	const { calls, problems, unread } = steps(root, ['file ../x.js\na', 'file out/x.js\na', 'file /etc/x\na', `edit src/a.js\n${pair('nope\n', 'z\n')}`, `edit twice.js\n${pair('x\n', 'z\n')}`, 'edit src/a.js\nlet a = 2;', `edit gone.js\n${pair('a\n', 'b\n')}`, 'read\n.env', 'tool nothing\n{}', 'tool grep\n{oops}'].map(text => block(`pipilot:${text}`)).join(''), tools);
	expect(calls).toEqual([]);
	expect(problems.length).toBe(10);
	expect(unread).toEqual(['src/a.js', 'twice.js']);
	for (const part of ['../x.js is outside the project', 'out/x.js is outside the project', 'does not have the old lines', 'more than once', 'gone.js is not there', '.env may hold keys', 'There is no tool nothing', 'not valid JSON']) expect(problems.join('\n')).toContain(part);
});

test('the request goes last, with its files but never with a secret one', () => {
	writeFileSync(join(root, '.env'), 'KEY=hunter2');
	writeFileSync(join(root, 'long.js'), 'x'.repeat(20_000));
	writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'shop', scripts: { test: 'vitest' }, dependencies: { react: '19' }, author: 'me@example.com' }));
	const text = prompt({ root, request: 'Fix it', files: ['src/a.js', '.env', '../../etc/passwd', 'long.js'], names: ['src/a.js', '.env', 'long.js'], problems: ['src/a.js line 1: a is not used'], attached: [{ name: 'brief.docx', text: 'Make it blue' }], tools: '- grep(pattern): Finds text' });
	for (const part of ['let a = 1;', '"react":"19"', 'pipilot:read\nlong.js', 'a is not used', 'ATTACHED brief.docx\n```\nMake it blue', '- grep(pattern)']) expect(text).toContain(part);
	for (const part of ['hunter2', '.env\n', 'passwd', 'me@example.com', 'xxxx']) expect(text).not.toContain(part);
	expect(text).toEndWith('MY REQUEST:\nFix it');
	expect(questionOf(text)).toBe('Fix it');
	expect(questionOf('Just a question')).toBe('Just a question');
	// The examples in it are ones this reader understands.
	expect(steps(root, text, tools).calls.map(({ name }) => name)).toEqual(['write_file', 'delete_file', 'read_file', 'read_file', 'bash', 'grep']);
});

test('no message is longer than the site sends', () => {
	const long = 'y'.repeat(50_000);
	writeFileSync(join(root, 'mid.js'), 'x'.repeat(9000));
	expect(prompt({ root, request: long, files: ['mid.js', 'src/a.js'], names: Array(900).fill('some/long/name.js'), problems: [long], attached: [{ name: 'a', text: long }], tools: 'z'.repeat(4500), progress: long }).length).toBeLessThanOrEqual(LIMIT);
	const text = results([{ title: 'FILE a', text: long }, { title: 'RAN npm test', text: `${long}the end`, tail: true }, { title: 'WROTE b', text: '' }, { title: 'grep', text: 'short' }]);
	expect(text.length).toBeLessThanOrEqual(LIMIT);
	expect(text.length).toBeGreaterThan(LIMIT - 800);
	for (const part of ['the end', 'short', 'WROTE b\n\n', 'ask for the lines']) expect(text).toContain(part);
	expect(questionOf(text)).toStartWith('Go on with my request');
});
