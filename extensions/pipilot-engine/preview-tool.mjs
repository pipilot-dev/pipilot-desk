// The agent's hands on the preview the person is watching: Shipvo's agent channel, loopback only.
import fs from 'node:fs';
import path from 'node:path';
import { createSdkMcpServer, tool } from 'anyclaude-sdk';

const text = (value, isError = false) => ({ content: [{ type: 'text', text: value }], isError });
export const TARGETS = ['ios', 'android', 'windows', 'mac', 'linux', 'web'];

/** One request on the running preview's agent channel. Shipvo accepts numeric ids only. */
export function act(dir, request, timeoutMs = 10_000) {
	const run = JSON.parse(fs.readFileSync(path.join(dir, '.shipvo/run.json'), 'utf8'));
	return new Promise((resolve, reject) => {
		const socket = new WebSocket(`ws://127.0.0.1:${run.port}/__shipvo/agent?role=driver&token=${run.token}`, { headers: { Origin: `http://127.0.0.1:${run.port}` } });
		const finish = (settle, value) => { clearTimeout(timer); socket.close(); settle(value); };
		const timer = setTimeout(() => finish(reject, new Error('The preview did not answer. Is its tab open?')), timeoutMs);
		socket.onopen = () => socket.send(JSON.stringify({ id: 1, ...request }));
		socket.onerror = () => finish(reject, new Error('No preview is running. Open it first.'));
		socket.onmessage = event => {
			const reply = JSON.parse(event.data);
			if (reply.id === 1) finish(resolve, reply);
		};
	});
}

/** `openPreview(target)` asks the IDE to start and show it, and resolves to a line describing the result. */
export function previewServer(cwd, openPreview, tools = []) {
	return createSdkMcpServer({
		name: 'ide',
		version: '1',
		tools: [...tools, tool('preview', 'Run and test the app in the IDE, where the person watches. '
			+ 'action "open" starts a preview on `target` (ios or android for Expo apps; windows, mac or linux for Electron apps; web otherwise). '
			+ 'Then "screen" reads what is shown, with a [ref=eN] for every control; "tap", "type", "scroll" and "back" act on it and return the new screen. '
			+ 'After changing an app, use it to check the change really works before saying it does. The web target can only be opened.', {
			type: 'object',
			properties: {
				action: { type: 'string', enum: ['open', 'screen', 'tap', 'type', 'scroll', 'back'] },
				target: { type: 'string', enum: TARGETS },
				ref: { type: 'string', description: 'The control, such as e12, from the last screen.' },
				text: { type: 'string' },
				enter: { type: 'boolean', description: 'Press Enter after typing.' },
				direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
			},
			required: ['action'],
		}, async ({ action, target, ...rest }) => {
			try {
				if (action === 'open') return text(await openPreview(target));
				const reply = await act(cwd, { type: action, ...rest });
				const screen = typeof reply.screen === 'string' ? reply.screen : JSON.stringify(reply.screen ?? reply);
				return text(`${reply.ok ? '' : `Failed: ${reply.error ?? 'the preview refused it'}\n`}${screen}`, !reply.ok);
			} catch (error) {
				return text(error.code === 'ENOENT' ? 'No phone or desktop preview is running. Open one first.' : error.message, true);
			}
		})],
	});
}
