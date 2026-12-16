import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, describe, it } from 'node:test';

import { run } from './fetch-type-files.mjs';

describe('fetch type files', () => {
	const authToken = 'session-token';
	const temporaryDirectories = [];
	let server;

	function createDirectory() {
		const directory = mkdtempSync(join(tmpdir(), 'fetch-type-files-'));
		temporaryDirectories.push(directory);
		return directory;
	}

	afterEach(async () => {
		if (!server) {
			return;
		}

		await new Promise((done) => server.close(done));
		server = undefined;
	});

	after(() => {
		for (const directory of temporaryDirectories) {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	/** Starts a server that behaves like the sign-in and the type files of an instance. */
	async function startInstance() {
		server = createServer((request, response) => {
			const send = (status, body, headers = {}) => {
				response.writeHead(status, { 'content-type': 'application/json', ...headers });
				response.end(JSON.stringify(body));
			};

			// Handle sign in and return a session cookie.
			if (request.method === 'POST' && request.url === '/rest/login') {
				let body = '';
				request.on('data', (chunk) => (body += chunk));
				request.on('end', () => {
					const login = JSON.parse(body);
					const isValid =
						login.emailOrLdapLoginId === 'owner@example.com' && login.password === 'secret';
					if (!isValid) return send(401, { message: 'Wrong username or password.' });
					send(200, {}, { 'set-cookie': `n8n-auth=${authToken}; Path=/; HttpOnly` });
				});
				return;
			}

			const hasSession = request.headers.cookie === `n8n-auth=${authToken}`;
			if (!hasSession) {
				return send(401, { message: 'Unauthorized' });
			}

			// Handle requests for node and credential type files.
			if (request.url === '/types/nodes.json') {
				return send(200, [{ name: 'n8n-nodes-base.gmail', displayName: 'Gmail', properties: [] }]);
			}
			if (request.url === '/types/credentials.json') {
				return send(200, []);
			}

			send(404, {});
		});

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

		const credentialsFile = join(outputDir, 'credentials.json');
		const nodesFile = join(outputDir, 'nodes.json');
		assert.equal(existsSync(credentialsFile), true);
		assert.equal(existsSync(nodesFile), true);

		const credentials = JSON.parse(readFileSync(credentialsFile, 'utf8'));
		const nodes = JSON.parse(readFileSync(nodesFile, 'utf8'));
		assert.deepEqual(credentials, []);
		assert.equal(nodes[0].name, 'n8n-nodes-base.gmail');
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
		assert.equal(
			io.read(),
			`Cannot sign in to ${host}: HTTP 401. Wrong username or password. If the account uses MFA, set N8N_MFA_CODE. If the instance uses SSO, copy the files in a browser.\n`,
		);
		assert.equal(existsSync(outputDir), false);
	});

	it('returns 1 when the instance cannot be reached', async () => {
		// A port that was just closed refuses the connection. Port 1 is blocked by fetch itself.
		const host = await startInstance();
		await new Promise((done) => server.close(done));
		server = undefined;
		const io = captureStderr();

		const code = await run({
			argv: instanceArgv(host, join(createDirectory(), 'input')),
			env: { N8N_PASSWORD: 'secret' },
			...io,
		});

		assert.equal(code, 1);
		assert.equal(
			io.read(),
			`Cannot reach ${host}/rest/login: connect ECONNREFUSED ${new URL(host).host}\n`,
		);
	});

	it('returns 1 when N8N_PASSWORD is not set', async () => {
		const io = captureStderr();

		const code = await run({
			argv: instanceArgv('http://127.0.0.1:1', join(createDirectory(), 'input')),
			env: {},
			...io,
		});

		assert.equal(code, 1);
		assert.equal(
			io.read(),
			`Set the environment variable N8N_PASSWORD.
Usage: node scripts/i18n/extract-node-translations/fetch-type-files.mjs --host <n8n url> --email <email> --output <folder>
The password for --email is read from N8N_PASSWORD. An MFA code, if the account needs one, is read from N8N_MFA_CODE.
`,
		);
	});
});
