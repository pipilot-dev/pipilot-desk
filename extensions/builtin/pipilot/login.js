// Opens PiPilot when the person signs in to the computer, so that the always-on agent works without them opening it.
// Only when they turn it on, and only for them: nothing here needs an administrator.
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const run = promisify(cp.execFile);
const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const FILE = {
	darwin: () => path.join(os.homedir(), 'Library/LaunchAgents/dev.pipilot.desktop.login.plist'),
	linux: () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart/pipilot-desktop.desktop'),
}[process.platform];
/** Starts without a window on the screen (native/crates/app/src/background.rs). */
const FLAG = '--background';
const xml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

let known;
/** Whether it is on. Windows keeps it in the registry, which is read once. */
function on() {
	if (FILE) return fs.existsSync(FILE());
	if (known === undefined && process.platform === 'win32') { try { cp.execFileSync('reg', ['query', RUN, '/v', 'PiPilot'], { stdio: 'ignore', windowsHide: true }); known = true; } catch { known = false; } }
	return known === true;
}
async function set(value, app) {
	if (value && (!app || !path.isAbsolute(app))) throw new Error('PiPilot’s own place on this computer was not found.');
	if (process.platform === 'win32') {
		if (value) await run('reg', ['add', RUN, '/v', 'PiPilot', '/t', 'REG_SZ', '/d', `"${app}" ${FLAG}`, '/f'], { windowsHide: true });
		else if (on()) await run('reg', ['delete', RUN, '/v', 'PiPilot', '/f'], { windowsHide: true });
		known = value;
		return;
	}
	const file = FILE();
	if (!value) { fs.rmSync(file, { force: true }); return; }
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, process.platform === 'darwin'
		? `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>dev.pipilot.desktop.login</string><key>ProgramArguments</key><array><string>${xml(app)}</string><string>${FLAG}</string></array><key>RunAtLoad</key><true/></dict></plist>\n`
		: `[Desktop Entry]\nType=Application\nName=PiPilot\nExec="${app.replace(/(["\\`$])/g, '\\$1')}" ${FLAG}\nTerminal=false\n`);
}

module.exports = { on, set, possible: !!FILE || process.platform === 'win32' };
