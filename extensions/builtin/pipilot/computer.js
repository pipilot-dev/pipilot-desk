// Computer use: the native workbench sees the screen, moves the mouse and shows the Stop bar
// (native/crates/app/src/workbench/computer_use.rs). This passes the agent's steps to it.
const vscode = require('vscode');

module.exports = class Computer {
	constructor(output) { this.output = output; this.used = false; }

	get on() { return vscode.workspace.getConfiguration('pipilot').get('computerUse') === true; }

	/** One step: `{ text, picture }`, `{ needs }` or `{ error }`. */
	async act(request) {
		this.used = true;
		try { return await vscode.commands.executeCommand('_pipilot.computer', request); } catch (error) {
			this.output.appendLine(`Computer use: ${error.message}`);
			return { error: error.message };
		}
	}

	/** The run is over: the Stop bar goes away. */
	end() {
		if (!this.used) return;
		this.used = false;
		vscode.commands.executeCommand('_pipilot.computer', { action: 'end' }).then(undefined, error => this.output.appendLine(`Computer use: ${error.message}`));
	}
};
