// The person's own models: what is asked of a server, where a key goes, and the agent at work on both kinds of server.
import { afterAll, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { Models, addressOf, labelOf } = createRequire(import.meta.url)('../../../extensions/builtin/pipilot/models.js');
const engine = join(import.meta.dir, '../../../extensions/builtin/pipilot/engine.js');
const base = mkdtempSync(join(tmpdir(), 'pipilot-models-'));
let asked: { path: string; headers: Headers; body: any }[] = [];
let answer: (path: string, body: any) => Response = () => new Response('{}', { status: 404 });
const server = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(request) { const path = new URL(request.url).pathname, body = await request.json().catch(() => undefined); asked.push({ path, headers: request.headers, body }); return answer(path, body); } });
/** Stands for PiPilot: it must hear nothing of the person's own models. */
const pipilot: string[] = [];
const account = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(request) { pipilot.push(`${request.url} ${JSON.stringify([...request.headers])} ${await request.text()}`); return new Response('{}', { status: 503 }); } });
afterAll(() => { server.stop(true); account.stop(true); rmSync(base, { recursive: true }); });
beforeEach(() => { asked = []; pipilot.length = 0; });
const root = `http://127.0.0.1:${server.port}`;
function make() {
	const state = new Map<string, any>(), secrets = new Map<string, string>();
	let changes = 0;
	const models = new Models({ globalState: { get: (key: string, other: any) => state.get(key) ?? other, update: async (key: string, value: any) => { value === undefined ? state.delete(key) : state.set(key, value); } }, secrets: { get: async (key: string) => secrets.get(key), store: async (key: string, value: string) => { secrets.set(key, value); }, delete: async (key: string) => { secrets.delete(key); } } }, () => { changes++; });
	return { models, state, secrets, changes: () => changes };
}

test('Kilo is there from the start, and nothing is chosen until the person does', async () => {
	const { models } = make();
	expect(models.menu()).toEqual({ type: 'models', chosen: null, models: [{ id: 'kilo|kilo-auto/free', label: 'Auto Free', hint: 'Kilo' }] });
	expect(await models.forAgent()).toEqual({ type: 'ownModel', model: null });
	await models.choose('kilo|kilo-auto/free');
	expect((await models.forAgent()).model).toEqual({ provider: 'kilo', name: 'Kilo', kind: 'openai', baseUrl: 'https://api.kilo.ai/api/gateway', model: 'kilo-auto/free', context: 256_000, key: undefined });
	await models.remove('kilo|kilo-auto/free');
	expect(models.chosen).toBeUndefined();
	expect(labelOf('nvidia/nemotron-3.5-super-vl:free')).toBe('nemotron-3.5-super-vl free');
});

test('a server of the person\'s own: its address, its models and its key', async () => {
	const { models, state, secrets } = make();
	answer = path => path === '/v1/models' ? Response.json({ data: [{ id: 'zeta', context_length: 64_000 }, { id: 'text-embedding-3' }, { id: 'alpha' }, { id: 'no-tools', supported_parameters: ['seed'] }] }) : new Response('', { status: 404 });
	const id = await models.addProvider({ name: 'Mine', kind: 'openai', baseUrl: `${root}/v1/chat/completions/`, key: ' sk-secret ' });
	expect(await models.find(id)).toEqual([{ model: 'alpha', context: undefined, free: undefined }, { model: 'zeta', context: 64_000, free: undefined }]);
	expect(asked[0].headers.get('authorization')).toBe('Bearer sk-secret');
	await models.add({ provider: id, model: 'zeta', context: 64_000 });
	expect((await models.forAgent()).model).toMatchObject({ provider: id, name: 'Mine', baseUrl: `${root}/v1`, model: 'zeta', key: 'sk-secret', context: 64_000 });
	// The key is in the keychain alone, and no page gets it.
	expect(JSON.stringify([...state])).not.toContain('sk-secret');
	expect(JSON.stringify([await models.page(), models.menu()])).not.toContain('sk-secret');
	await models.removeProvider(id);
	expect([secrets.size, models.chosen, models.custom.length]).toEqual([0, undefined, 0]);
	expect(models.setKey('kilo', 'two words')).rejects.toThrow('no spaces');
});

test('a key is never sent unencrypted over the internet, or on to another address', async () => {
	expect(addressOf('http://192.168.1.20:8080/v1/')).toBe('http://192.168.1.20:8080/v1');
	expect(addressOf('https://a.b/v1/messages')).toBe('https://a.b/v1');
	for (const bad of ['http://example.com/v1', 'ftp://localhost', 'https://me:key@a.b/v1', 'https://a.b/v1?key=x', 'a.b']) expect(() => addressOf(bad)).toThrow();
	const { models } = make();
	const id = await models.addProvider({ name: '', kind: 'openai', baseUrl: root, key: 'k' });
	answer = path => path === '/models' ? Response.redirect(`http://127.0.0.1:${account.port}/models`) : new Response('{}');
	expect(models.find(id)).rejects.toThrow(/does not answer|could not/);
	expect(pipilot).toEqual([]);
});

const events = (list: object[], named = false) => new Response(list.map(event => `${named ? `event: ${(event as any).type}\n` : ''}data: ${JSON.stringify(event)}\n\n`).join('') + (named ? '' : 'data: [DONE]\n\n'), { headers: { 'content-type': 'text/event-stream' } });
/** The agent, signed out, asked to write a file with a model of the person's own. */
async function work(kind: string, more = {}) {
	const home = mkdtempSync(join(base, 'home-')), project = join(home, 'project');
	mkdirSync(project);
	const at = `http://127.0.0.1:${account.port}`;
	const child = Bun.spawn([process.execPath, engine, project], { cwd: project, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore', env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PIPILOT_SUPABASE_URL: at, PIPILOT_API_ROOT: at, PIPILOT_LLM_BASE: at } });
	const send = (message: object) => { child.stdin.write(`${JSON.stringify(message)}\n`); child.stdin.flush(); };
	send({ type: 'autoApprove', value: true });
	send({ type: 'ownModel', model: { provider: 'mine', name: 'Mine', kind, baseUrl: `${root}/v1`, model: 'big-one', key: 'sk-own', context: 100_000, ...more } });
	send({ type: 'prompt', id: 1, text: 'Write a.txt', mode: 'agent' });
	const said: any[] = [];
	let rest = '';
	const decoder = new TextDecoder();
	read: for await (const part of child.stdout) {
		const lines = (rest + decoder.decode(part)).split('\n');
		rest = lines.pop()!;
		for (const line of lines) { said.push(JSON.parse(line)); if (said.at(-1).type === 'busy' && !said.at(-1).busy) break read; }
	}
	child.kill();
	await child.exited;
	return { said, project, text: said.filter(({ type }) => type === 'text').map(({ text }) => text).join('') };
}

test('the agent works with a server that speaks as OpenAI\'s does, without a PiPilot account', async () => {
	answer = (_, body) => body.messages.some(({ role }: any) => role === 'tool')
		? events([{ choices: [{ delta: { content: 'Done.' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }])
		: events([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'write_file', arguments: '{"path":"a.txt","content":"hi"}' } }] } }] }, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]);
	const { project, text, said } = await work('openai');
	expect(said.filter(({ type }) => type === 'error')).toEqual([]);
	expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('hi');
	expect(text).toBe('Done.');
	expect(asked[0]).toMatchObject({ path: '/v1/chat/completions', body: { model: 'big-one' } });
	expect(asked[0].headers.get('authorization')).toBe('Bearer sk-own');
	expect([...asked[0].headers.keys()].filter(name => name.startsWith('x-pp'))).toEqual([]);
	expect(pipilot.join('\n')).not.toMatch(/sk-own|a\.txt/);
}, 20_000);

test('and with one that speaks as Anthropic\'s does', async () => {
	answer = (_, body) => {
		const after = JSON.stringify(body.messages).includes('tool_result');
		const block = after ? { type: 'text', text: '' } : { type: 'tool_use', id: 't1', name: 'write_file', input: {} };
		return events([{ type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } }, { type: 'content_block_start', index: 0, content_block: block }, { type: 'content_block_delta', index: 0, delta: after ? { type: 'text_delta', text: 'Done.' } : { type: 'input_json_delta', partial_json: '{"path":"a.txt","content":"hi"}' } }, { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: after ? 'end_turn' : 'tool_use' }, usage: { output_tokens: 9 } }, { type: 'message_stop' }], true);
	};
	const { project, text } = await work('anthropic');
	expect(existsSync(join(project, 'a.txt'))).toBe(true);
	expect(text).toBe('Done.');
	expect(asked[0].path).toBe('/v1/messages');
	expect(asked[0].headers.get('x-api-key')).toBe('sk-own');
	expect(pipilot.join('\n')).not.toContain('sk-own');
}, 20_000);

test('a refusal is told in words, and is not sent on to PiPilot', async () => {
	answer = () => Response.json({ error: { message: 'bad key' } }, { status: 401 });
	const { said } = await work('openai', { key: undefined });
	expect(said.find(({ type }) => type === 'error').text).toBe('Mine asks for a key. Add yours under Models.');
	expect(pipilot.join('\n')).not.toContain('Write a.txt');
}, 40_000);

test('any number of servers of either kind, each with its own key and models', async () => {
	const { models } = make();
	const ids: string[] = [];
	for (let n = 0; n < 24; n++) ids.push(await models.addProvider({ name: 'Same name', kind: n % 2 ? 'anthropic' : 'openai', baseUrl: `https://s${n}.example.com/v1`, key: `key-${n}` }));
	expect(new Set(ids).size).toBe(24);
	for (const id of ids) for (const model of ['one', 'two']) await models.add({ provider: id, model });
	expect(models.menu().models).toHaveLength(49);
	for (const [n, id] of ids.entries()) {
		await models.choose(`${id}|two`);
		expect((await models.forAgent()).model).toMatchObject({ kind: n % 2 ? 'anthropic' : 'openai', baseUrl: `https://s${n}.example.com/v1`, model: 'two', key: `key-${n}` });
	}
	await models.removeProvider(ids[0]);
	expect([models.custom.length, await models.key(ids[1])]).toEqual([23, 'key-1']);
});
