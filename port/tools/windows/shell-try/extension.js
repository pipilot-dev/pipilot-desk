// Starts a child as PiPilot's extension starts its agent, which then runs commands as the agent does.
const cp = require('node:child_process'), path = require('node:path'), vscode = require('vscode');
exports.activate = () => {
	const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
	const child = cp.spawn(process.execPath, [path.join(__dirname, 'agent.js'), root], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
	child.stdin.on('error', () => {});
	child.stdout.on('data', () => {});
	child.stderr.on('data', () => {});
};
