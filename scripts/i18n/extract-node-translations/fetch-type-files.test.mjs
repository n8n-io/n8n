import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { run } from './fetch-type-files.mjs';

const temporaryDirectories = [];

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

function createDirectory() {
	const directory = mkdtempSync(join(tmpdir(), 'fetch-type-files-'));
	temporaryDirectories.push(directory);
	return directory;
}

describe('fetch type files', () => {
	const authToken = 'session-token';
	const servers = [];

	afterEach(async () => {
		await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
	});

	/** Starts a server that behaves like the sign-in and the type files of an instance. */
	async function startInstance({ mfaCode } = {}) {
		const server = createServer((request, response) => {
			const send = (status, body, headers = {}) => {
				response.writeHead(status, { 'content-type': 'application/json', ...headers });
				response.end(JSON.stringify(body));
			};

			if (request.method === 'POST' && request.url === '/rest/login') {
				let body = '';
				request.on('data', (chunk) => (body += chunk));
				request.on('end', () => {
					const login = JSON.parse(body);
					const isValid =
						login.emailOrLdapLoginId === 'owner@example.com' &&
						login.password === 'secret' &&
						login.mfaCode === mfaCode;
					if (!isValid) return send(401, { message: 'Wrong username or password.' });
					send(200, {}, { 'set-cookie': `n8n-auth=${authToken}; Path=/; HttpOnly` });
				});
				return;
			}

			const hasSession = request.headers.cookie === `n8n-auth=${authToken}`;
			if (!hasSession) return send(401, { message: 'Unauthorized' });
			if (request.url === '/types/nodes.json') {
				return send(200, [{ name: 'n8n-nodes-base.gmail', displayName: 'Gmail', properties: [] }]);
			}
			if (request.url === '/types/credentials.json') return send(200, []);
			send(404, {});
		});
		servers.push(server);
		await new Promise((ready) => server.listen(0, '127.0.0.1', ready));

		return `http://127.0.0.1:${server.address().port}`;
	}

	function captureStderr() {
		let text = '';
		return {
			stderr: { write: (chunk) => (text += chunk) },
			read: () => text,
		};
	}

	function instanceArgv(host, outputDir) {
		return ['--host', host, '--email', 'owner@example.com', '--output', outputDir];
	}

	it('signs in, fetches the type files and writes the node file', async () => {
		const host = await startInstance();
		const outputDir = join(createDirectory(), 'input');
		const io = captureStderr();

		const code = await run({
			argv: instanceArgv(`${host}/`, outputDir),
			env: { N8N_PASSWORD: 'secret' },
			...io,
		});

		assert.equal(code, 0, io.read());
		const nodes = JSON.parse(readFileSync(join(outputDir, 'nodes.json'), 'utf8'));
		assert.equal(nodes[0].name, 'n8n-nodes-base.gmail');
		assert.deepEqual(JSON.parse(readFileSync(join(outputDir, 'credentials.json'), 'utf8')), []);
	});

	it('sends the MFA code from N8N_MFA_CODE with the sign-in', async () => {
		const host = await startInstance({ mfaCode: '123456' });
		const outputDir = join(createDirectory(), 'input');
		const io = captureStderr();

		const code = await run({
			argv: instanceArgv(host, outputDir),
			env: { N8N_PASSWORD: 'secret', N8N_MFA_CODE: '123456' },
			...io,
		});

		assert.equal(code, 0, io.read());
	});

	it('returns 1 and writes no file when the sign-in fails', async () => {
		const host = await startInstance();
		const outputDir = join(createDirectory(), 'input');
		const io = captureStderr();

		const code = await run({
			argv: instanceArgv(host, outputDir),
			env: { N8N_PASSWORD: 'wrong' },
			...io,
		});

		assert.equal(code, 1);
		assert.match(io.read(), /Cannot sign in to .*HTTP 401\. Wrong username or password\./);
		assert.equal(existsSync(outputDir), false);
	});

	it('returns 1 when the instance cannot be reached', async () => {
		const host = await startInstance();
		await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
		const io = captureStderr();

		const code = await run({
			argv: instanceArgv(host, join(createDirectory(), 'input')),
			env: { N8N_PASSWORD: 'secret' },
			...io,
		});

		assert.equal(code, 1);
		assert.match(io.read(), /Cannot reach .*\/rest\/login/);
	});

	it('returns 1 when N8N_PASSWORD is not set', async () => {
		const io = captureStderr();

		const code = await run({
			argv: instanceArgv('http://127.0.0.1:1', join(createDirectory(), 'input')),
			env: {},
			...io,
		});

		assert.equal(code, 1);
		assert.match(io.read(), /^Set the environment variable N8N_PASSWORD\./);
	});
});
