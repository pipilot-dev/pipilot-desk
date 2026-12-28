// The models a person can use in place of PiPilot's: some answer without a key, others with the person's own, any server
// that speaks as OpenAI's or Anthropic's does can be added, and Ollama and LM Studio run on this computer. Keys are in
// the system's keychain (SecretStorage), never in the settings, and go to their own server only.

const crypto = require('node:crypto');

/** `keyless`: it answers without a key. `free`: a key costs nothing. `note`: what to know before using it. */
const PROVIDERS = [
	{ id: 'kilo', name: 'Kilo', kind: 'openai', baseUrl: 'https://api.kilo.ai/api/gateway', keyless: true, start: 'kilo-auto/free', keyUrl: 'https://app.kilo.ai', hint: 'Free without a key, within a limit. Your own key lifts it.', note: 'Free models may keep and train on what you send. Leave out anything confidential.' },
	{ id: 'ovh', name: 'OVHcloud', kind: 'openai', baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1', keyless: true, start: 'Qwen3.8-27B', keyUrl: 'https://endpoints.ai.cloud.ovh.net', hint: 'Free without a key, but only 2 requests a minute. Good for short questions.' },
	{ id: 'openrouter', name: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', free: true, start: 'openrouter/free', keyUrl: 'https://openrouter.ai/settings/keys', hint: 'One key for hundreds of models, some of them free.', note: 'Free models may keep and train on what you send.' },
	{ id: 'gemini', name: 'Google Gemini', kind: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', free: true, keyUrl: 'https://aistudio.google.com/apikey', hint: 'A free key from Google AI Studio has a daily limit.', note: 'Google may use what you send with a free key.' },
	{ id: 'zen', name: 'OpenCode Zen', kind: 'openai', baseUrl: 'https://opencode.ai/zen/v1', free: true, keyUrl: 'https://opencode.ai/auth', hint: 'Models chosen for coding. Those that end in -free cost nothing.' },
	{ id: 'nvidia', name: 'NVIDIA', kind: 'openai', baseUrl: 'https://integrate.api.nvidia.com/v1', free: true, keyUrl: 'https://build.nvidia.com', hint: 'A free key to try open models.', note: 'For trying out only: NVIDIA logs what you send.' },
	{ id: 'mistral', name: 'Mistral', kind: 'openai', baseUrl: 'https://api.mistral.ai/v1', free: true, keyUrl: 'https://console.mistral.ai/api-keys', hint: 'Its free plan has a limit per minute and month.' },
	{ id: 'groq', name: 'Groq', kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1', free: true, keyUrl: 'https://console.groq.com/keys', hint: 'Very fast. The free plan is too small for large projects.' },
	{ id: 'ollama', name: 'Ollama', kind: 'openai', baseUrl: 'http://localhost:11434/v1', keyless: true, local: true, keyUrl: 'https://ollama.com/download', hint: 'Runs on this computer. Nothing leaves it.', note: 'Choose a model that can use tools, and set its context length to 32k or more.' },
	{ id: 'lmstudio', name: 'LM Studio', kind: 'openai', baseUrl: 'http://localhost:1234/v1', keyless: true, local: true, keyUrl: 'https://lmstudio.ai', hint: 'Runs on this computer. Turn on its local server first.' },
	{ id: 'anthropic', name: 'Anthropic', kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', keyUrl: 'https://console.anthropic.com/settings/keys', hint: 'Claude models with your own key.' },
	{ id: 'openai', name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys', hint: 'GPT models with your own key.' },
	{ id: 'deepseek', name: 'DeepSeek', kind: 'openai', baseUrl: 'https://api.deepseek.com/v1', keyUrl: 'https://platform.deepseek.com/api_keys', hint: 'Low prices, with your own key.' },
];
const NOT_CHAT = /embed|whisper|tts|speech|transcri|rerank|moderation|guard|image|diffusion|lyria|veo|dall-e|bge-|ocr|realtime|audio/i;
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[\w-]+\.local)$/;

/** The address of a server as the clients want it, or an error in plain words. A key is never sent unencrypted. */
function addressOf(text) {
	let url;
	try { url = new URL(String(text).trim()); } catch { throw new Error('Give the whole address, such as https://api.example.com/v1.'); }
	if (url.username || url.password || url.search || url.hash) throw new Error('Give only the address. The key goes in its own box.');
	if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL.test(url.hostname))) throw new Error('The address must begin with https://, unless the server is on your own network.');
	return url.href.replace(/\/+$/, '').replace(/\/(chat\/completions|messages|models)$/, '');
}
const labelOf = model => model === 'kilo-auto/free' ? 'Auto Free' : model.split('/').at(-1).replace(/[:-]free$/, ' free');
const roomOf = model => [model.context_length, model.context_window, model.max_model_len, model.max_context_length].map(Number).find(size => size > 0);

class Models {
	/** `changed()` runs when the models or the chosen one do. */
	constructor({ globalState, secrets }, changed = () => {}) { Object.assign(this, { globalState, secrets, changed }); }
	get custom() { return this.globalState.get('models.custom', []); }
	get providers() { return [...PROVIDERS, ...this.custom]; }
	provider(id) { return this.providers.find(provider => provider.id === id); }
	/** The models in the menu of the chat: `{ provider, model, context }`. Kilo's is there from the start. */
	get list() { return this.globalState.get('models.list', [{ provider: 'kilo', model: 'kilo-auto/free', context: 256_000 }]).filter(({ provider }) => this.provider(provider)); }
	idOf({ provider, model }) { return `${provider}|${model}`; }
	get chosen() { const id = this.globalState.get('models.chosen'); return this.list.find(model => this.idOf(model) === id); }
	key(id) { return this.secrets.get(`models.key.${id}`); }

	/** For the menu of the chat. */
	menu() { return { type: 'models', chosen: this.chosen ? this.idOf(this.chosen) : null, models: this.list.map(model => ({ id: this.idOf(model), label: labelOf(model.model), hint: this.provider(model.provider).name })) }; }
	/** For the Models page: no key, only whether there is one. */
	async page() {
		return { chosen: this.chosen && this.idOf(this.chosen), list: this.list.map(model => ({ ...model, id: this.idOf(model), label: labelOf(model.model), name: this.provider(model.provider).name })), providers: await Promise.all(this.providers.map(async provider => ({ ...provider, hasKey: !!await this.key(provider.id) }))) };
	}
	/** What the agent needs to use the chosen model. */
	async forAgent() {
		const { chosen } = this;
		if (!chosen) return { type: 'ownModel', model: null };
		const { id, name, kind, baseUrl, local } = this.provider(chosen.provider);
		return { type: 'ownModel', model: { provider: id, name, kind, baseUrl, model: chosen.model, context: chosen.context ?? (local ? 32_000 : 128_000), key: await this.key(id) } };
	}
	async choose(id) {
		await this.globalState.update('models.chosen', this.list.some(model => this.idOf(model) === id) ? id : undefined);
		await this.changed();
	}
	async setKey(id, key) {
		if (!this.provider(id)) return;
		const text = String(key ?? '').trim();
		if (/[^\x21-\x7e]/.test(text)) throw new Error('A key has no spaces or special characters. Copy it again.');
		if (text) await this.secrets.store(`models.key.${id}`, text); else await this.secrets.delete(`models.key.${id}`);
		await this.changed();
	}
	/** The models a provider has now. Without a key, only those that answer without one. */
	async find(id) {
		const provider = this.provider(id), key = await this.key(id);
		if (!provider) return [];
		if (!key && !provider.keyless && !provider.custom && !['openrouter', 'zen', 'nvidia'].includes(id)) throw new Error('Add your key first.');
		let response;
		try {
			response = await fetch(`${provider.baseUrl}/models${provider.kind === 'anthropic' ? '?limit=200' : ''}`, { redirect: 'error', signal: AbortSignal.timeout(12_000), headers: !key ? {} : provider.kind === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { Authorization: `Bearer ${key}` } });
		} catch { throw new Error(provider.local || LOCAL.test(new URL(provider.baseUrl).hostname) ? `${provider.name} does not answer on this computer. Start it, then try again.` : `${provider.name} could not be reached.`); }
		if (response.status === 401 || response.status === 403) throw new Error(key ? `${provider.name} did not accept the key.` : `${provider.name} asks for a key.`);
		if (!response.ok) throw new Error(`${provider.name} gave no list of models (${response.status}). You can type the name of one.`);
		const body = await response.json().catch(() => undefined);
		const models = (Array.isArray(body) ? body : body?.data ?? body?.models ?? []).filter(model => typeof (model?.id ?? model?.name) === 'string').map(model => ({ ...model, id: String(model.id ?? model.name).replace(/^models\//, '') }));
		const usable = models.filter(model => !NOT_CHAT.test(model.id) && !(model.supported_parameters && !model.supported_parameters.includes('tools')));
		const isFree = model => model.isFree === true || /[:-]free$|\/free$/.test(model.id);
		return usable.filter(model => id !== 'kilo' || key || isFree(model)).map(model => ({ model: model.id, context: roomOf(model), free: provider.keyless && !key || isFree(model) || undefined }))
			.sort((a, b) => (b.model === provider.start) - (a.model === provider.start) || !!b.free - !!a.free || a.model.localeCompare(b.model)).slice(0, 600);
	}
	async add({ provider, model, context }, choose = true) {
		const name = String(model ?? '').trim().slice(0, 200);
		if (!this.provider(provider) || !name) throw new Error('Give the name of a model.');
		const entry = { provider, model: name, context: Number(context) > 0 ? Number(context) : undefined };
		await this.globalState.update('models.list', [...this.list.filter(other => this.idOf(other) !== this.idOf(entry)), entry]);
		if (choose) await this.choose(this.idOf(entry)); else await this.changed();
	}
	async remove(id) {
		await this.globalState.update('models.list', this.list.filter(model => this.idOf(model) !== id));
		await this.changed();
	}
	/** A server of the person's own. Gives its id. */
	async addProvider({ name, kind, baseUrl, key }) {
		const address = addressOf(baseUrl);
		const label = String(name ?? '').trim().slice(0, 60) || new URL(address).hostname;
		const id = `custom-${crypto.randomUUID()}`;
		await this.globalState.update('models.custom', [...this.custom, { id, name: label, kind: kind === 'anthropic' ? 'anthropic' : 'openai', baseUrl: address, custom: true, hint: address }]);
		try { await this.setKey(id, key); } catch (error) { await this.removeProvider(id); throw error; }
		return id;
	}
	async removeProvider(id) {
		if (!this.custom.some(provider => provider.id === id)) return;
		await this.secrets.delete(`models.key.${id}`);
		await this.globalState.update('models.list', this.list.filter(({ provider }) => provider !== id));
		await this.globalState.update('models.custom', this.custom.filter(provider => provider.id !== id));
		await this.changed();
	}
}

module.exports = { Models, PROVIDERS, addressOf, labelOf };
