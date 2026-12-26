// The agent's hands on the IDE itself: what its extensions know about the code, and its own settings, shortcuts and
// extensions. The work is done in the extension host (extensions/builtin/pipilot/ide.js); this describes it to the model.
import { tool } from 'anyclaude-sdk';

/** Guards what the agent and extensions may do; the IDE refuses these too (ide.js). */
export const LOCKED_SETTING = /^(pipilot\.|security\.|update\.|http\.proxy|extensions\.(stores|verifySignature|gallery|supportUntrusted))/i;
const LOOK = 'See what the IDE and its installed extensions know. Actions: '
	+ '"problems" (errors and warnings from language servers and linters, for `path` or the whole project: check it after editing code); '
	+ '"definition", "references", "hover" (for `symbol` on `line` of `path`: exact, unlike a text search); "symbols" (the outline of `path`, or a project-wide `query`); '
	+ '"extensions" (installed ones, or matching `query`), "store" (extensions to install, by `query`); '
	+ '"commands" (what can be run, by `query`), "settings" (keys and values, by `query`), "themes".';
const CHANGE = 'Change or use the IDE when the person asks for it. They approve every call. Actions: '
	+ '"command" (run `id` with `args`: any command of the IDE or an installed extension; find ids with look "commands"); '
	+ '"install" or "uninstall" (extension `id`, publisher.name, from look "store"); '
	+ '"setting" (`key` and `value`, null for the default; themes are workbench.colorTheme; `scope` "project" for this project only); '
	+ '"shortcut" (`key` such as ctrl+alt+p, `id` of a command, optional `when`); '
	+ '"rename" (`symbol` on `line` of `path` to `value`, everywhere it is used), "format" (`path`, with the project\'s formatter); '
	+ '"extension" (build and install a small extension of the person\'s own when no setting or store extension does the job: `id` a short-name, `name` what people call it, `contributes` as in package.json, `code` one CommonJS extension.js using the vscode API with no other packages. The same id replaces it). '
	+ 'Prefer a setting, then a well-known extension, then building one.';
const string = { type: 'string' };

/** `ask(kind, input)` resolves to { text, isError } from the IDE. */
export const ideTools = ask => [['look', LOOK, {
	action: { type: 'string', enum: ['problems', 'definition', 'references', 'hover', 'symbols', 'extensions', 'store', 'commands', 'settings', 'themes'] },
	path: string, line: { type: 'integer', description: 'From 1.' }, symbol: string, query: string,
}], ['change', CHANGE, {
	action: { type: 'string', enum: ['command', 'install', 'uninstall', 'setting', 'shortcut', 'rename', 'format', 'extension'] },
	id: string, args: { type: 'array', items: {} }, key: string, value: { description: 'Any JSON value.' }, scope: { type: 'string', enum: ['user', 'project'] },
	when: string, path: string, line: { type: 'integer' }, symbol: string, name: string, contributes: { type: 'object' }, code: string,
}]].map(([name, description, properties]) => tool(name, description, { type: 'object', properties, required: ['action'] }, async input => {
	const { text, isError } = await ask(name, input) ?? { text: 'The IDE did not answer.', isError: true };
	return { content: [{ type: 'text', text }], isError };
}));
