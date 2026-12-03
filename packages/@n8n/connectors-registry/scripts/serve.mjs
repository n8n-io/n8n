// Serves a built registry directory over HTTP, to act as a private registry endpoint.
// Usage: node scripts/serve.mjs <dir> <port>
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';

const [dirArg = 'dist/ghe-overlay', portArg = '5690'] = process.argv.slice(2);
const dir = resolve(dirArg);
const types = { '.json': 'application/json', '.svg': 'image/svg+xml' };

createServer(async (req, res) => {
	const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
	const file = normalize(join(dir, pathname));
	if (!file.startsWith(dir)) {
		res.writeHead(403).end();
		return;
	}
	try {
		const body = await readFile(file);
		res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(body);
	} catch {
		res.writeHead(404).end();
	}
}).listen(Number(portArg), () => {
	console.log(`Serving ${dir} at http://localhost:${portArg}/`);
});
