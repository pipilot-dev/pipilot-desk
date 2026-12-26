// A stand-in for the PiPilot cloud: the API of docs/cloud-agents.md over real agent processes in temporary folders, and a
// scripted model. The sandbox of a run is a folder, and its supervisor is the code below.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';

const root = join(import.meta.dir, '../../..');
const engine = join(root, 'extensions/builtin/pipilot/engine.js');
const { pack, unpack } = createRequire(import.meta.url)(join(root, 'extensions/builtin/pipilot/archive.js'));
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
export const PERSON = 'person-token';

type Call = { name: string; input: object };
export type Step = { text?: string; call?: Call; hold?: Promise<unknown> };
export type Seen = { turn: string; token: string; said: string; system: string; messages: { role: string; content: unknown }[]; tools: string[] };
type Run = {
	runId: string; name: string; baseId: string; sha256: string; clientId: string; status: string; createdAt: string; home: string; work: string; token: string;
	events: { seq: number; at: string; message: { type: string; [key: string]: unknown } }[]; child?: ChildProcess; archive?: Buffer; result?: Buffer; changed?: object[]; sent: Set<string>; start?: object; ending?: boolean; upload: Buffer; written: object[];
};

export function standIn(port = 0) {
	const runs = new Map<string, Run>();
	const seen: Seen[] = [];
	const acts: { act: string; body: Record<string, unknown> }[] = [];
	const control = {
		limits: { allowed: true, activeRuns: 0, maxActiveRuns: 2, minutesUsed: 0, minutesLimit: 600, maxRunMinutes: 120, maxUploadBytes: 50_000_000 },
		/** What the model does: given the last thing the person said and the steps since. */
		model: (_said: string, _after: number, _seen: Seen): Step => ({ text: 'Done.' }),
		/** Answers the next calls of these acts with a lost connection. */
		drop: [] as string[],
	};
	const files = (folder: string, base = ''): string[] => readdirSync(join(folder, base), { withFileTypes: true }).flatMap(entry => entry.name === '.git' || entry.name === 'node_modules' ? [] : entry.isDirectory() ? files(folder, join(base, entry.name)) : [join(base, entry.name)]);

	function launch(run: Run, restarted: boolean) {
		const child = run.child = spawn('node', [engine, run.work, '--cloud'], { cwd: run.work, env: { PATH: process.env.PATH, HOME: run.home, PIPILOT_RUN_TOKEN: run.token, PIPILOT_API_ROOT: origin, PIPILOT_LLM_BASE: origin, PIPILOT_SUPABASE_URL: origin, NO_PROXY: '127.0.0.1' } as never });
		child.stderr!.on('data', data => { if (!/Warning|trace-warnings|Reparsing|To eliminate/.test(String(data))) process.stderr.write(data); });
		createInterface({ input: child.stdout! }).on('line', line => {
			const message = JSON.parse(line);
			run.events.push({ seq: run.events.length + 1, at: new Date().toISOString(), message });
			if (message.type === 'busy') run.status = message.busy ? 'working' : 'idle';
			if (message.type === 'question' || message.type === 'permission') run.status = 'waiting';
			if (message.type === 'answered') run.status = 'working';
		});
		child.on('exit', () => { if (run.child === child && !run.ending) { if (restarted) run.status = 'failed'; else launch(run, true); } });
		child.stdin!.write(`${JSON.stringify({ type: 'start', ...run.start, ...(restarted ? { restarted } : {}) })}\n`);
		// The real supervisor sends again what it is not sure of; here that is everything.
		if (restarted) for (const message of run.written) child.stdin!.write(`${JSON.stringify(message)}\n`);
	}
	async function finish(run: Run) {
		run.ending = true;
		run.child?.kill();
		if (run.child && run.child.exitCode === null && run.child.signalCode === null) await new Promise(resolve => run.child!.once('exit', resolve));
		const before = unpack(run.archive);
		const was = new Map<string, Buffer>([...before].filter(([name]) => name.startsWith('project/') && !name.startsWith('project/.git/')).map(([name, { data }]: [string, { data: Buffer }]) => [name.slice(8), data]));
		const now = files(run.work);
		const entries: object[] = [];
		run.changed = [];
		for (const file of now) {
			const data = readFileSync(join(run.work, file));
			if (was.get(file)?.equals(data)) continue;
			run.changed.push({ path: file, status: was.has(file) ? 'M' : 'A' });
			entries.push({ name: `files/${file}`, data });
		}
		for (const file of was.keys()) if (!now.includes(file)) run.changed.push({ path: file, status: 'D' });
		entries.push({ name: 'result.json', data: JSON.stringify({ version: 1, baseId: run.baseId, changed: run.changed }) });
		const sessions = join(run.home, '.pipilot/sessions');
		if (existsSync(sessions)) for (const name of readdirSync(sessions)) entries.push({ name: `session/${name}`, data: readFileSync(join(sessions, name)) });
		const target = join(run.home, 'result.tar.gz');
		await pack(target, entries);
		run.result = readFileSync(target);
		run.status = 'finished';
	}
	const fail = (status: number, code: string, error: string) => Response.json({ code, error }, { status });
	const shown = ({ runId, name, baseId, status, createdAt }: Run) => ({ runId, name, baseId, status, createdAt, updatedAt: createdAt, minutes: 3 });

	async function api(request: Request) {
		if (request.headers.get('authorization') !== `Bearer ${PERSON}`) return fail(401, 'signed_out', 'Sign in');
		const { act, ...body } = await request.json() as { act: string; [key: string]: never };
		acts.push({ act, body });
		const lost = control.drop.indexOf(act);
		if (act === 'limits') return Response.json({ ...control.limits, activeRuns: [...runs.values()].filter(({ status }) => !['finished', 'failed', 'stopped'].includes(status)).length });
		if (act === 'list') return Response.json({ runs: [...runs.values()].map(shown).reverse() });
		if (act === 'create') {
			let run = [...runs.values()].find(({ clientId }) => clientId === body.clientId);
			if (!run) {
				const home = mkdtempSync(join(tmpdir(), 'pp-cloud-'));
				run = { runId: randomUUID(), home, work: join(home, 'work'), token: `run-${randomUUID()}`, status: 'uploading', createdAt: new Date().toISOString(), events: [], sent: new Set(), upload: Buffer.alloc(0), written: [], ...body as object } as unknown as Run;
				runs.set(run.runId, run);
			}
			return Response.json({ runId: run.runId, uploadUrl: `${origin}/upload/${run.runId}`, uploadHeaders: { 'x-upload': 'yes' } });
		}
		const run = runs.get(body.runId);
		if (!run) return fail(404, 'not_found', 'No such run');
		switch (act) {
			case 'get': return Response.json({ run: shown(run) });
			case 'start': {
				if (!run.archive) return fail(400, 'bad_request', 'The upload has not finished');
				const packed = unpack(run.archive);
				for (const [name, { data, run: executable }] of packed) {
					const place = name.startsWith('project/') ? join(run.work, name.slice(8)) : name.startsWith('session/') ? join(run.home, '.pipilot/sessions', name.slice(8)) : undefined;
					if (!place) continue;
					mkdirSync(dirname(place), { recursive: true });
					writeFileSync(place, data, { mode: executable ? 0o755 : 0o644 });
				}
				mkdirSync(run.work, { recursive: true });
				const { sessionId, turnId, leftOut } = JSON.parse(packed.get('run.json').data.toString());
				const { tier, mode, prompt, autoApprove } = body as Record<string, unknown>;
				run.start = { sessionId, turnId, leftOut, tier, mode, prompt, autoApprove };
				run.status = 'starting';
				launch(run, false);
				return Response.json({ status: run.status });
			}
			case 'events': {
				const after = Number(body.after);
				for (let i = 0; i < 20 && run.events.length <= after && run.status !== 'finished'; i++) await Bun.sleep(25);
				return Response.json({ events: run.events.slice(after, after + 500), status: run.status, more: run.events.length > after + 500 });
			}
			case 'send': {
				if (!run.sent.has(body.id)) { run.sent.add(body.id); if ((body.message as { type: string }).type === 'prompt') run.written.push(body.message); run.child!.stdin!.write(`${JSON.stringify(body.message)}\n`); }
				// The message arrived and the answer to it did not.
				if (lost >= 0) { control.drop.splice(lost, 1); return new Response(null, { status: 599 }); }
				return Response.json({ ok: true });
			}
			case 'finish':
				if (run.status !== 'finished') await finish(run);
				// Packing took longer than the connection lasted.
				if (lost >= 0) { control.drop.splice(lost, 1); return new Response('<html>', { status: 524 }); }
				return Response.json({ status: run.status });
			case 'result': return Response.json({ resultUrl: `${origin}/result/${run.runId}`, sha256: hash(run.result!), bytes: run.result!.length, changed: run.changed });
			case 'delete': run.ending = true; run.child?.kill(); runs.delete(run.runId); return Response.json({ ok: true });
		}
		return fail(400, 'bad_request', 'Unknown act');
	}
	/** The sandbox's own address: pieces at an offset, how far it got, and `/done`. */
	async function upload(request: Request) {
		const { pathname, searchParams } = new URL(request.url);
		if (request.headers.get('authorization') || request.headers.get('x-upload') !== 'yes') return Response.json({ error: 'Not allowed.' }, { status: 401 });
		const [, , runId, done] = pathname.split('/');
		const run = runs.get(runId)!;
		if (request.method === 'GET') return Response.json({ bytes: run.upload.length, prepared: !!run.archive });
		if (done) {
			if (hash(run.upload) !== run.sha256) return Response.json({ error: 'The upload was damaged on the way.' }, { status: 400 });
			run.archive = run.upload;
			return Response.json({ ok: true });
		}
		const offset = Number(searchParams.get('offset'));
		const piece = Buffer.from(await request.arrayBuffer());
		if (piece.length > 1 << 20) return new Response('<html>', { status: 502 });
		if (offset > run.upload.length) return Response.json({ error: 'Chunk out of order.', bytes: run.upload.length }, { status: 409 });
		if (offset === run.upload.length) run.upload = Buffer.concat([run.upload, piece]);
		const lost = control.drop.indexOf('upload');
		if (lost >= 0) { control.drop.splice(lost, 1); return new Response('<html>', { status: 502 }); }
		return Response.json({ bytes: run.upload.length });
	}
	async function model(request: Request) {
		const { messages, tools } = await request.json() as { messages: Seen['messages']; tools?: { function: { name: string } }[] };
		const words = (content: unknown) => typeof content === 'string' ? content : (content as { text?: string }[] ?? []).map(part => part.text ?? '').join('');
		const last = messages.findLastIndex(({ role }) => role === 'user');
		const one: Seen = { turn: request.headers.get('x-pp-turn') ?? '', token: request.headers.get('authorization') ?? '', said: words(messages[last]?.content), system: words(messages[0].content), messages, tools: (tools ?? []).map(tool => tool.function.name) };
		seen.push(one);
		const step = control.model(one.said, messages.length - 1 - last, one);
		await step.hold;
		const line = (delta: object, finish?: string) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
		let out = step.text ? line({ role: 'assistant', content: step.text }) : '';
		if (step.call) out += line({ tool_calls: [{ index: 0, id: randomUUID(), type: 'function', function: { name: step.call.name, arguments: JSON.stringify(step.call.input) } }] });
		return new Response(`${out}${line({}, step.call ? 'tool_calls' : 'stop')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
	}
	const server = Bun.serve({
		port, hostname: '127.0.0.1', idleTimeout: 60,
		async fetch(request) {
			const { pathname } = new URL(request.url);
			if (pathname === '/api/cloud/desk_runs') return api(request);
			if (pathname.endsWith('/chat/completions')) return model(request);
			if (pathname.startsWith('/upload/')) return upload(request);
			if (pathname.startsWith('/result/')) return new Response(runs.get(pathname.slice(8))!.result as never);
			if (pathname.includes('prompt_quota_get')) return Response.json({ pilot_used: 0, lite_used: 0 });
			if (pathname.includes('billing')) return Response.json({ plan: 'pilot' });
			return Response.json({}, { status: 404 });
		},
	});
	const origin = `http://127.0.0.1:${server.port}`;
	return { origin, runs, seen, acts, control, stop() { for (const run of runs.values()) { run.ending = true; run.child?.kill(); rmSync(run.home, { recursive: true, force: true }); } server.stop(true); } };
}
