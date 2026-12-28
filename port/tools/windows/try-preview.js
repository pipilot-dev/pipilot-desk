// Run by the app's own Bun: does a page in a folder with a space in its name get served, started as preview.js does and
// as it did before?
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
(async () => {
	const site = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'preview-')), 'PiPilot Projects');
	fs.mkdirSync(site);
	fs.writeFileSync(path.join(site, 'index.html'), 'Hello from a folder with a space');
	let port = 45_610;
	for (const shell of [true, false]) {
		const child = cp.spawn(process.execPath, [process.argv[2], site, String(++port)], { cwd: site, shell });
		let said = '';
		for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { said += data; });
		child.on('error', error => { said += error.message; });
		let page;
		for (let tries = 0; tries < 20 && !page; tries++) { await new Promise(resolve => setTimeout(resolve, 300)); page = await fetch(`http://127.0.0.1:${port}/`).then(reply => reply.text(), () => undefined); }
		console.log(`${shell ? 'through the shell' : 'directly'}: ${page ? page.slice(0, 40) : `not served. ${said.trim().slice(0, 200)}`}`);
		child.kill();
	}
	process.exit();
})();
