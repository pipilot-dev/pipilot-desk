// What keeps a request below the size a model's server takes.
import { expect, test } from 'bun:test';
import { MOST, fitted, typeOf } from '../../../extensions/pipilot-engine/fit.mjs';

const picture = (size: number, mark: string) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${mark}${'A'.repeat(size)}` } });
const body = (messages: object[]) => JSON.stringify({ model: 'm', stream: true, tools: [{ type: 'function' }], messages });
const system = { role: 'system', content: `Rules ${'r'.repeat(5000)}` };

test('a request that fits is sent as it is', () => {
	const text = body([system, { role: 'user', content: 'Hello' }]);
	expect(fitted(text)).toBe(text);
	expect(fitted(undefined)).toBeUndefined();
	expect(fitted('x'.repeat(MOST + 1))).toHaveLength(MOST + 1);
});

test('the oldest pictures go first, and the last one stays', () => {
	const text = body([system, { role: 'user', content: 'Build it' }, ...['1', '2', '3', '4'].map(mark => ({ role: 'user', content: [{ type: 'text', text: 'From the tools' }, picture(1_500_000, `mark${mark}`)] }))]);
	const sent = fitted(text)!;
	expect(Buffer.byteLength(sent)).toBeLessThanOrEqual(MOST);
	expect(['1', '2', '3', '4'].map(mark => sent.includes(`mark${mark}`))).toEqual([false, false, true, true]);
	expect(JSON.parse(sent)).toMatchObject({ model: 'm', stream: true, messages: [system, { content: 'Build it' }, { content: [{}, { type: 'text' }] }, {}, {}, {}] });
});

test('then the long texts of old steps, never what the person wrote, and calls stay readable', () => {
	const call = (id: string, content: string) => ({ role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: `${id}.js`, content }) } }] });
	const wanted = `Please ${'é'.repeat(50_000)}`;
	const messages = [system, { role: 'user', content: wanted }, call('a', 'a'.repeat(2_500_000)), { role: 'tool', tool_call_id: 'a', content: 't'.repeat(900_000) }, call('b', 'b'.repeat(900_000)), { role: 'tool', tool_call_id: 'b', content: 'ok' }];
	const sent = JSON.parse(fitted(body(messages))!);
	expect(sent.messages.map(({ role }: any) => role)).toEqual(messages.map(({ role }: any) => role));
	expect(sent.messages[1].content).toBe(wanted);
	expect(JSON.parse(sent.messages[2].tool_calls[0].function.arguments)).toMatchObject({ path: 'a.js', content: expect.stringMatching(/^a{2000}\n\[The rest was left out/) });
	expect(JSON.parse(sent.messages[4].tool_calls[0].function.arguments).content).toHaveLength(900_000);
	expect(sent.messages[0]).toEqual(system);
});

test('Anthropic\'s shape as well, down to a small limit', () => {
	const image = (mark: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: mark + 'A'.repeat(300_000) } });
	const text = body([{ role: 'user', content: 'Hi' }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: [{ type: 'text', text: 'x' }, image('old')] }] }, { role: 'assistant', content: [{ type: 'tool_use', id: '2', name: 'write', input: { content: 'y'.repeat(300_000) } }] }, { role: 'user', content: [image('new')] }]);
	const sent = fitted(text, 400_000)!;
	expect([sent.includes('old'), sent.includes('new'), sent.length < 400_000]).toEqual([false, true, true]);
	expect(fitted(text, 50_000)!.length).toBeLessThan(50_000);
});

test('a picture\'s type is read from its bytes', () => {
	expect(['/9j/4AAQ', 'iVBORw0KGgo', 'UklGRiQ'].map(typeOf)).toEqual(['image/jpeg', 'image/png', 'image/webp']);
});
