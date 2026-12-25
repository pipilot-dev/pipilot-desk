// Serves a folder of plain HTML for the web preview, on loopback only, and reloads the page when a file changes.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = fs.realpathSync(process.argv[2]);
const types = { html: 'text/html', htm: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', json: 'application/json', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', woff2: 'font/woff2', ico: 'image/x-icon' };
const pages = new Set();
let timer;
fs.watch(root, { recursive: true }, (_, name) => {
	if (!name || /(^|[\\/])(\.|node_modules)/.test(name)) return;
	clearTimeout(timer);
	timer = setTimeout(() => { for (const page of pages) page.write('data: reload\n\n'); }, 120);
}).on('error', () => {});
http.createServer((request, response) => {
	if (request.url === '/__pipilot_reload') {
		response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }).write(':\n\n');
		pages.add(response);
		request.on('close', () => pages.delete(response));
		return;
	}
	try {
		let file = fs.realpathSync(path.join(root, decodeURIComponent(new URL(request.url, 'http://x').pathname)));
		if (file !== root && !file.startsWith(root + path.sep)) throw new Error('outside');
		if (path.relative(root, file).split(path.sep).some(part => part.startsWith('.'))) throw new Error('hidden');
		if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
		let body = fs.readFileSync(file);
		if (/\.html?$/i.test(file)) body = Buffer.concat([body, Buffer.from('<script>new EventSource("/__pipilot_reload").onmessage = () => location.reload()</script>')]);
		response.writeHead(200, { 'Content-Type': types[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
	} catch { response.writeHead(404).end('Not found'); }
}).listen(Number(process.argv[3]), '127.0.0.1');
