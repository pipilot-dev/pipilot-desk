// Models the person chose instead of PiPilot's: Kilo and others that answer without a key, their own keys, any server
// that speaks as OpenAI's or Anthropic's does, and models on their own computer. The key goes to that server and nowhere
// else, and nothing of the PiPilot account goes there.
import { createAnthropicClient, createOpenAIClient } from 'anyclaude-sdk';

const LOCAL = /^https?:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:|\/|$)/;

export class OwnModel {
	/** `{ provider, name, kind, baseUrl, model, key, context, keyless }`, as ../builtin/pipilot/models.js keeps it. */
	constructor(chosen) {
		Object.assign(this, chosen);
		const common = { baseUrl: this.baseUrl, model: this.model, apiKey: this.key || undefined, retry: { maxAttempts: 4 } };
		this.client = this.kind === 'anthropic' ? createAnthropicClient({ ...common, maxTokens: 16_000 }) : createOpenAIClient(common);
	}
	async streamChat(messages, options) {
		try { return await this.client.streamChat(messages, { ...options, model: this.model }); } catch (error) {
			if (options?.signal?.aborted) throw error;
			throw Object.assign(new Error(this.why(error)), { own: true, __noRetry: true });
		}
	}
	/** Why it did not answer, for the person. */
	why(error) {
		const text = String(error?.message ?? error), status = error?.status ?? Number(/\((\d{3})\)/.exec(text)?.[1]);
		const said = /"message"\s*:\s*"((?:[^"\\]|\\.){1,300})/.exec(text)?.[1]?.replace(/\\"/g, '"').replace(/\\n/g, ' ');
		if (status === 429) return this.key ? `${this.name} says you reached a limit. Try again later, or choose another model.` : `You reached what ${this.name} gives without a key. Wait a little, choose another model, or add your own key under Models.`;
		if (status === 401 || status === 403) return this.key ? `${this.name} did not accept your key. Check it under Models.` : `${this.name} asks for a key. Add yours under Models.`;
		if (status === 402) return `${this.name} says there is no credit left for this model.`;
		if (status === 404) return `${this.name} does not have the model ${this.model}. Choose another one under Models.`;
		if (!status && /fetch failed|network|socket|ECONN|ENOTFOUND|unable to connect|refused/i.test(text)) return LOCAL.test(this.baseUrl) ? `${this.name} does not answer on this computer. Start it, then send your message again.` : `${this.name} could not be reached. Check your internet connection and try again.`;
		return `${this.name} did not answer${status ? ` (${status})` : ''}. ${said ?? text.slice(0, 300)}`;
	}
	/** Ollama cuts long conversations off without a word when its context is small: said once, with what to do. */
	async tooSmall() {
		if (this.provider !== 'ollama') return;
		try {
			const { models = [] } = await (await fetch(new URL('/api/ps', this.baseUrl), { signal: AbortSignal.timeout(3000) })).json();
			const size = models.find(({ name, model }) => name === this.model || model === this.model)?.context_length;
			if (size && size < 32_000) return `Ollama runs ${this.model} with room for ${size.toLocaleString('en')} tokens, which is too little for work on a project: it forgets the beginning. Set the context length to 32k or more in Ollama's settings.`;
		} catch { /* an older Ollama does not tell */ }
	}
}
