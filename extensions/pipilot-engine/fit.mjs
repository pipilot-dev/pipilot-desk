// Keeps a request to a model small enough for its server. The website's own takes 4.5 MB and refuses more before anyone
// looks at it (413), and a conversation is sent whole with every step.

/** The type of a picture in base64, by its first bytes. */
export const typeOf = data => data.startsWith('/9j/') ? 'image/jpeg' : data.startsWith('UklGR') ? 'image/webp' : data.startsWith('R0lGOD') ? 'image/gif' : 'image/png';

export const MOST = 4_000_000;
const PICTURE = new Set(['image', 'image_url', 'input_image', 'file', 'document']);
const GONE = '[An earlier picture or file was left out to keep the conversation small. Take or read it again if you need it.]';
const CUT = '\n[The rest was left out to keep the conversation small. Read it again if you need it.]';
const LONG = 2000;

/** Every string of an answer or a tool's result, and of what a tool was given, cut to a beginning. */
function shorten(value) {
	if (typeof value === 'string') return value.length > LONG ? value.slice(0, LONG) + CUT : value;
	if (Array.isArray(value)) return value.map(shorten);
	if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shorten(inner)]));
	return value;
}
const shortCall = call => {
	try { return { ...call, function: { ...call.function, arguments: JSON.stringify(shorten(JSON.parse(call.function.arguments))) } }; } catch { return call; }
};
/** A message without its long texts. What the person wrote stays, and so do the instructions. */
function lighter(message) {
	if (message.role === 'tool') return { ...message, content: shorten(message.content) };
	const calls = message.tool_calls && { tool_calls: message.tool_calls.map(shortCall) };
	const content = Array.isArray(message.content) ? message.content.map(block => block.type === 'tool_result' ? { ...block, content: shorten(block.content) } : block.type === 'tool_use' ? { ...block, input: shorten(block.input) } : block) : message.content;
	return { ...message, content, ...calls };
}

/**
 * The body of a request, a JSON text, made to fit in `most` bytes: the oldest pictures go first, then the long texts of the
 * oldest steps. The last of each stays as long as it can. The conversation itself is not changed.
 */
export function fitted(body, most = MOST) {
	const sizeOf = text => Buffer.byteLength(text);
	if (typeof body !== 'string' || sizeOf(body) <= most) return body;
	let request;
	try { request = JSON.parse(body); } catch { return body; }
	if (!Array.isArray(request.messages)) return body;
	const messages = request.messages;
	let over = sizeOf(body) - most;
	const change = (index, message) => { over -= sizeOf(JSON.stringify(messages[index])) - sizeOf(JSON.stringify(message)); messages[index] = message; };
	const pictures = messages.flatMap((message, index) => Array.isArray(message.content) ? message.content.flatMap((block, at) => PICTURE.has(block.type) ? [{ index, at }]
		: block.type === 'tool_result' && Array.isArray(block.content) ? block.content.flatMap((inner, within) => PICTURE.has(inner.type) ? [{ index, at, within }] : []) : []) : []);
	const removePicture = ({ index, at, within }) => change(index, { ...messages[index], content: messages[index].content.map((block, place) => place !== at ? block
		: within === undefined ? { type: 'text', text: GONE } : { ...block, content: block.content.map((inner, spot) => spot === within ? { type: 'text', text: GONE } : inner) }) });
	const last = pictures.pop();
	for (const picture of pictures) { if (over <= 0) break; removePicture(picture); }
	for (let index = 0; index < messages.length && over > 0; index++) if (messages[index].role !== 'system') change(index, lighter(messages[index]));
	if (over > 0 && last) removePicture(last);
	return JSON.stringify(request);
}
