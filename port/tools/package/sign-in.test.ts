// A sign-in is renewed the way the sign-in server asks for, and one that ended is said in the chat.
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const engine = join(import.meta.dir, '../../../extensions/builtin/pipilot/engine.js');
const base = mkdtempSync(join(tmpdir(), 'pipilot-sign-in-'));
afterAll(() => rmSync(base, { recursive: true }));
const APP = 'the-ide';
const now = () => Math.floor(Date.now() / 1000);
const tokenOf = (claims: object) => `h.${Buffer.from(JSON.stringify({ sub: 'u', ...claims })).toString('base64url')}.s`;

/** Asks the engine who is signed in, with a sign-in that ran out, and gives what it said and what the server was asked. */
async function start(claims: object, answer: (path: string, form: URLSearchParams, save: (session: object) => void) => Response, message: object = { type: 'account' }, until = 'account', site?: (request: Request) => Response | undefined) {
	const home = mkdtempSync(join(base, 'home-'));
	const file = join(home, '.pipilot/credentials.json');
	const save = (session: object) => writeFileSync(file, JSON.stringify(session));
	mkdirSync(join(home, '.pipilot'));
	save({ access_token: tokenOf(claims), refresh_token: 'old', expires_at: now() - 5 });
	const asked: string[] = [];
	const server = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(request) {
		const url = new URL(request.url);
		if (url.pathname === '/api/cloud/idesignin') return site?.(request) ?? new Response('{}', { status: 403 });
		if (!url.pathname.endsWith('/token')) return new Response('{}', { status: 404 });
		const body = await request.text();
		asked.push(url.pathname);
		return answer(url.pathname, body.startsWith('{') ? new URLSearchParams(JSON.parse(body)) : new URLSearchParams(body), save);
	} });
	const root = `http://127.0.0.1:${server.port}`;
	const child = Bun.spawn([process.execPath, engine, home], { cwd: home, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore', env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PIPILOT_SUPABASE_URL: root, PIPILOT_API_ROOT: root, PIPILOT_LLM_BASE: root } });
	child.stdin.write(`${JSON.stringify(message)}\n`); child.stdin.flush();
	const said: any[] = [];
	let rest = '';
	const decoder = new TextDecoder();
	read: for await (const part of child.stdout) {
		const lines = (rest + decoder.decode(part)).split('\n');
		rest = lines.pop()!;
		for (const line of lines) { said.push(JSON.parse(line)); if (said.at(-1).type === until) break read; }
	}
	child.kill(); server.stop(true);
	return { said, asked, saved: JSON.parse(readFileSync(file, 'utf8')) };
}
const renewed = (claims: object) => Response.json({ access_token: tokenOf(claims), refresh_token: 'new', expires_in: 3600 });
const refused = () => Response.json({ error: 'invalid_client' }, { status: 400 });

test('a sign-in of the IDE is renewed as the IDE, any other as before', async () => {
	const server = (path: string, form: URLSearchParams) => path === '/auth/v1/oauth/token' && form.get('client_id') === APP && form.get('grant_type') === 'refresh_token' && form.get('refresh_token') === 'old' ? renewed({ client_id: APP }) : refused();
	const own = await start({ client_id: APP }, server);
	expect(own.said.at(-1).signedIn).toBe(true);
	expect(own.asked).toEqual(['/auth/v1/oauth/token']);
	expect(own.saved.refresh_token).toBe('new');
	const other = await start({}, path => path === '/auth/v1/token' ? renewed({}) : refused());
	expect(other.said.at(-1).signedIn).toBe(true);
	expect(other.asked).toEqual(['/auth/v1/token']);
});

test('one renewed by another window is used, and a busy server signs nobody out', async () => {
	const other = await start({ client_id: APP }, (_, __, save) => { save({ access_token: tokenOf({ client_id: APP }), refresh_token: 'theirs', expires_at: now() + 3600 }); return refused(); });
	expect(other.said.at(-1).signedIn).toBe(true);
	expect(other.saved.refresh_token).toBe('theirs');
	const busy = await start({ client_id: APP }, () => new Response('', { status: 429 }));
	expect(busy.said.at(-1).error).toContain('still saved');
	expect(busy.saved.refresh_token).toBe('old');
});

test('a prompt with a sign-in that ended says so and offers to sign in', async () => {
	const { said } = await start({ client_id: APP }, refused, { type: 'prompt', text: 'Hi', mode: 'agent' }, 'account');
	expect(said.find(({ type }) => type === 'error').text).toBe('Your sign-in has ended. Sign in again, then send your message once more.');
	expect(said.at(-1).signedIn).toBe(false);
});

test('the website gets a code for the person signed in here, and none when it is refused', async () => {
	const saved = { client_id: APP };
	const server = (path: string) => path === '/auth/v1/oauth/token' ? renewed(saved) : refused();
	const { said } = await start(saved, server, { type: 'siteCode', id: 'x' }, 'siteCode');
	expect(said.at(-1)).toEqual({ type: 'siteCode', id: 'x' });
	const given = await start(saved, server, { type: 'siteCode', id: 'y' }, 'siteCode', request => request.headers.get('authorization') === `Bearer ${tokenOf(saved)}` && request.method === 'POST' ? Response.json({ code: 'once' }) : undefined);
	expect(given.said.at(-1)).toEqual({ type: 'siteCode', id: 'y', code: 'once' });
});
