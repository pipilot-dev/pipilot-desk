// A request to a model, with what comes of it told while it runs: a server that thinks long, writes a large file or went
// silent all look the same otherwise.
import path from 'node:path';
import { MOST, fitted } from './fit.mjs';

// Some servers send a large file in one piece, after minutes without a word. A computer's own model also has to load.
const SILENT_FOR = 300_000, SILENT_FOR_LOCAL = 900_000, SAY_WAITING_AFTER = 10_000;

/** What an event of the answer says is being done: `{ thinking }`, or `{ tool, args }` with a piece of a call. */
function heardIn(event) {
	const delta = event.choices?.[0]?.delta ?? event.delta ?? {};
	const call = delta.tool_calls?.[0]?.function;
	if (call) return { tool: call.name, args: call.arguments ?? '' };
	if (event.content_block?.type === 'tool_use') return { tool: event.content_block.name, args: '' };
	if (typeof delta.partial_json === 'string') return { args: delta.partial_json };
	return delta.reasoning || delta.reasoning_content || delta.thinking ? { thinking: true } : undefined;
}

/** A `fetch` for a model called `name`. `doing(words)` hears what goes on; `silentFor` is how long it may say nothing. */
export function watchedFetch({ name, local = false, doing = () => {}, silentFor = local ? SILENT_FOR_LOCAL : SILENT_FOR, waitingAfter = SAY_WAITING_AFTER }) {
	return async (url, init) => {
		const stop = new AbortController();
		let heard = Date.now(), last = 'Thinking', saidAt = 0, tool = '', args = '', rest = '';
		const say = words => { if (words !== last) { last = words; saidAt = Date.now(); doing(words); } };
		doing(last);
		const timer = setInterval(() => {
			const silent = Date.now() - heard;
			if (silent >= silentFor) stop.abort(Object.assign(new Error('silent'), { silentFor: Math.round(silentFor / 60_000) }));
			else if (silent >= waitingAfter) say(`Waiting for ${name}`);
		}, Math.min(1000, waitingAfter / 4));
		const over = () => clearInterval(timer);
		const read = text => {
			const lines = (rest + text).split('\n');
			rest = lines.pop();
			for (const line of lines) {
				if (!line.startsWith('data:')) continue;
				let event;
				try { event = JSON.parse(line.slice(5)); } catch { continue; }
				const found = heardIn(event);
				if (!found) continue;
				if (found.thinking) { say('Thinking'); continue; }
				if (found.tool) { tool = found.tool; args = ''; }
				args += found.args;
				const file = /"(?:file_)?path"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(args.slice(0, 2000))?.[1];
				if (!/write|edit|create|patch/i.test(tool) || !file) say('Working');
				else if (Date.now() - saidAt > 500) say(`Writing ${path.basename(file.replaceAll('\\\\', '/'))}${args.length > 2048 ? ` · ${Math.round(args.length / 1024)} KB` : ''}`);
			}
		};
		try {
			const signal = init.signal ? AbortSignal.any([init.signal, stop.signal]) : stop.signal;
			let response = await fetch(url, { ...init, signal });
			// How much a server takes is for it to say.
			for (let most = Math.min(MOST, Buffer.byteLength(init.body) / 2); response.status === 413 && most > 100_000; most /= 2) response = await fetch(url, { ...init, body: fitted(init.body, most), signal });
			if (!response.ok || !response.body) { over(); return response; }
			heard = Date.now();
			const reader = response.body.getReader(), decoder = new TextDecoder();
			return new Response(new ReadableStream({
				async pull(controller) {
					try {
						const { value, done } = await reader.read();
						if (done) { over(); controller.close(); return; }
						heard = Date.now();
						read(decoder.decode(value, { stream: true }));
						controller.enqueue(value);
					} catch (error) { over(); controller.error(stop.signal.aborted ? stop.signal.reason : error); }
				},
				cancel(reason) { over(); return reader.cancel(reason); },
			}), { status: response.status, headers: response.headers });
		} catch (error) { over(); throw stop.signal.aborted && !init.signal?.aborted ? stop.signal.reason : error; }
	};
}
