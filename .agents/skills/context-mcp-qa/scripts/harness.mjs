/**
 * Harness for live exploratory QA of the instance MCP server.
 *
 * Boots a disposable n8n from this checkout's build, signs up an owner, turns
 * MCP access on and hands back helpers for the two ways a sweep talks to it:
 *
 *   connectClient()  a real MCP client (the SDK n8n itself ships with), for
 *                    everything a well-behaved client does
 *   rawMcp()         a bare HTTP request, for what a compliant client cannot
 *                    send: wrong headers, broken envelopes, GET/HEAD probes
 *
 * Usage (from the repo root, after `pnpm agent:setup build`):
 *
 *   import { startInstance, connectClient, rawMcp, createReport } from
 *     './.agents/skills/context-mcp-qa/scripts/harness.mjs';
 *
 * See smoke.mjs next to this file for a complete, runnable example.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
export const MCP_PATH = '/mcp-server/http';

// The MCP SDK and Ajv are dependencies of packages/cli, not of the repo root.
const cliRequire = createRequire(join(REPO_ROOT, 'packages/cli/package.json'));

const live = new Set();
process.on('exit', () => {
	for (const proc of live) proc.kill('SIGKILL');
});

function assertNodeVersion() {
	const wanted = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).engines?.node;
	const min = Number(/(\d+)/.exec(wanted ?? '')?.[1] ?? 0);
	const major = Number(process.versions.node.split('.')[0]);
	if (major < min) {
		throw new Error(
			`n8n needs Node ${wanted}, this is ${process.version}. Run the script with a newer ` +
				'node binary (CI runners keep them under /opt/hostedtoolcache/node/).',
		);
	}
}

async function freePort() {
	return await new Promise((done, fail) => {
		const srv = createServer();
		srv.on('error', fail);
		srv.listen(0, '127.0.0.1', () => {
			const { port } = srv.address();
			srv.close(() => done(port));
		});
	});
}

function cookiesFrom(res) {
	return res.headers
		.getSetCookie()
		.map((c) => c.split(';')[0])
		.join('; ');
}

function mergeCookies(...headers) {
	const jar = new Map();
	for (const header of headers) {
		for (const pair of (header ?? '').split('; ').filter(Boolean)) {
			jar.set(pair.split('=')[0], pair);
		}
	}
	return [...jar.values()].join('; ');
}

/**
 * Boot a disposable n8n (SQLite, own user folder, free port) and prepare it
 * for MCP: owner signed up, MCP access on, owner's MCP API key fetched.
 *
 * @param {object} [options]
 * @param {Record<string, string>} [options.env] extra environment for n8n
 * @param {boolean} [options.enableMcp=true] false leaves MCP access off
 * @param {number} [options.readyTimeoutMs=120000]
 */
export async function startInstance({ env = {}, enableMcp = true, readyTimeoutMs = 120_000 } = {}) {
	assertNodeVersion();
	const port = await freePort();
	const baseUrl = `http://127.0.0.1:${port}`;
	const userFolder = mkdtempSync(join(tmpdir(), 'n8n-mcp-qa-'));
	const logLines = [];

	const proc = spawn(process.execPath, [join(REPO_ROOT, 'packages/cli/bin/n8n'), 'start'], {
		cwd: REPO_ROOT,
		env: {
			...process.env,
			N8N_USER_FOLDER: userFolder,
			N8N_PORT: String(port),
			N8N_HOST: '127.0.0.1',
			N8N_PROTOCOL: 'http',
			N8N_SECURE_COOKIE: 'false',
			N8N_DIAGNOSTICS_ENABLED: 'false',
			N8N_PERSONALIZATION_ENABLED: 'false',
			N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
			N8N_TEMPLATES_ENABLED: 'false',
			DB_TYPE: 'sqlite',
			N8N_LOG_LEVEL: 'info',
			...env,
		},
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	live.add(proc);
	for (const stream of [proc.stdout, proc.stderr]) {
		stream.on('data', (chunk) => logLines.push(...chunk.toString().split('\n').filter(Boolean)));
	}

	const instance = {
		baseUrl,
		mcpUrl: baseUrl + MCP_PATH,
		userFolder,
		cookie: '',
		apiKey: undefined,
		/** Every line n8n has printed so far. */
		logs: () => [...logLines],
		/**
		 * Call the internal REST API as the owner. Throws on a non-2xx answer
		 * unless `allowFailure` is set; returns `{ status, ok, data }`.
		 */
		async rest(path, { method = 'GET', body, allowFailure = false } = {}) {
			const res = await fetch(baseUrl + path, {
				method,
				headers: { 'content-type': 'application/json', cookie: instance.cookie },
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			const text = await res.text();
			let json;
			try {
				json = text ? JSON.parse(text) : undefined;
			} catch {
				json = text;
			}
			if (!res.ok && !allowFailure) {
				throw new Error(`${method} ${path} answered ${res.status}: ${text.slice(0, 500)}`);
			}
			return { status: res.status, ok: res.ok, data: json?.data ?? json };
		},
		/** Create a workflow the MCP server may see (`availableInMCP` on). */
		async createWorkflow(workflow) {
			const { data } = await instance.rest('/rest/workflows', {
				method: 'POST',
				body: { ...workflow, settings: { availableInMCP: true, ...workflow.settings } },
			});
			return data;
		},
		async setMcpAccess(enabled) {
			await instance.rest('/rest/mcp/settings', {
				method: 'PATCH',
				body: { mcpAccessEnabled: enabled },
			});
			if (enabled) {
				const { data } = await instance.rest('/rest/mcp/api-key');
				instance.apiKey = data.apiKey;
			}
		},
		/** Stop n8n and delete its user folder. */
		async stop() {
			if (proc.exitCode === null) {
				const exited = new Promise((done) => proc.once('exit', done));
				proc.kill('SIGTERM');
				const timer = setTimeout(() => proc.kill('SIGKILL'), 5000);
				await exited;
				clearTimeout(timer);
			}
			live.delete(proc);
			rmSync(userFolder, { recursive: true, force: true });
		},
	};

	try {
		await waitUntilReady(instance, proc, readyTimeoutMs);
		const setup = await fetch(`${baseUrl}/rest/owner/setup`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				email: 'owner@example.com',
				firstName: 'QA',
				lastName: 'Owner',
				password: 'Password123!',
			}),
		});
		if (!setup.ok) throw new Error(`Owner setup answered ${setup.status}: ${await setup.text()}`);
		instance.cookie = cookiesFrom(setup);
		if (enableMcp) await instance.setMcpAccess(true);
	} catch (error) {
		await instance.stop();
		throw error;
	}
	return instance;
}

// `/healthz/readiness` turns green before the REST API stops answering
// "n8n is starting up", so wait for a JSON answer from the API as well.
async function waitUntilReady(instance, proc, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (proc.exitCode !== null) {
			throw new Error(
				`n8n exited with code ${proc.exitCode} while starting:\n${instance.logs().slice(-40).join('\n')}`,
			);
		}
		try {
			const ready = await fetch(`${instance.baseUrl}/healthz/readiness`);
			const settings = ready.ok ? await fetch(`${instance.baseUrl}/rest/settings`) : undefined;
			if (settings?.ok && settings.headers.get('content-type')?.includes('application/json'))
				return;
		} catch {
			// not listening yet
		}
		await new Promise((done) => setTimeout(done, 400));
	}
	throw new Error(
		`n8n was not ready after ${timeoutMs} ms:\n${instance.logs().slice(-40).join('\n')}`,
	);
}

/**
 * Connect a real MCP client over Streamable HTTP. The SDK does the handshake
 * and, once `listTools()` has run, refuses `callTool()` results that break the
 * tool's `outputSchema`.
 *
 * @param {object} instance from startInstance()
 * @param {object} [options]
 * @param {string} [options.token] bearer token; the owner's MCP API key by default
 * @returns {Promise<{ client, transport, protocolVersion: string, close(): Promise<void> }>}
 */
export async function connectClient(instance, { token = instance.apiKey } = {}) {
	const { Client } = cliRequire('@modelcontextprotocol/sdk/client/index.js');
	const { StreamableHTTPClientTransport } = cliRequire(
		'@modelcontextprotocol/sdk/client/streamableHttp.js',
	);
	const transport = new StreamableHTTPClientTransport(new URL(instance.mcpUrl), {
		requestInit: { headers: token ? { authorization: `Bearer ${token}` } : {} },
	});
	const client = new Client({ name: 'n8n-mcp-qa', version: '1.0.0' }, { capabilities: {} });
	await client.connect(transport);
	return {
		client,
		transport,
		/** The protocol revision this client and the server agreed on. */
		protocolVersion: transport.protocolVersion,
		close: async () => await client.close(),
	};
}

let rpcId = 0;

/**
 * The SDK client speaks an older protocol revision than the server's newest,
 * so the newest one is only reachable with bare requests. This builds a
 * well-formed one to pass to rawMcp(); break a copy of it for negative tests.
 *
 *   await rawMcp(instance, modernRequest('tools/call', { name, arguments: {} }));
 */
export function modernRequest(method, params = {}, protocolVersion = '2026-07-28') {
	return {
		method,
		params: {
			...params,
			_meta: {
				'io.modelcontextprotocol/protocolVersion': protocolVersion,
				'io.modelcontextprotocol/clientCapabilities': {},
				...params._meta,
			},
		},
		headers: {
			'mcp-protocol-version': protocolVersion,
			'mcp-method': method,
			...(params.name ? { 'mcp-name': params.name } : {}),
		},
	};
}

/**
 * Send one bare HTTP request to the MCP endpoint. Nothing is added for you
 * beyond the bearer token and JSON content headers, so a request can be as
 * wrong as the scenario needs.
 *
 * @param {object} instance from startInstance()
 * @param {object} [request]
 * @param {string} [request.httpMethod='POST']
 * @param {string} [request.method] JSON-RPC method; builds the body for you
 * @param {object} [request.params] JSON-RPC params
 * @param {unknown} [request.body] sent as is instead of a built JSON-RPC body
 * @param {Record<string, string>} [request.headers] added to, or replacing, the defaults
 * @param {string | null} [request.token] bearer token; null sends none
 * @returns {Promise<{ status: number, headers: Headers, body: unknown, messages: unknown[] }>}
 */
export async function rawMcp(
	instance,
	{ httpMethod = 'POST', method, params, body, headers = {}, token = instance.apiKey } = {},
) {
	const hasBody = httpMethod === 'POST';
	const payload = body ?? { jsonrpc: '2.0', id: ++rpcId, method, params };
	const res = await fetch(instance.mcpUrl, {
		method: httpMethod,
		headers: {
			...(hasBody
				? { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
				: {}),
			...(token ? { authorization: `Bearer ${token}` } : {}),
			...headers,
		},
		body: hasBody ? (typeof payload === 'string' ? payload : JSON.stringify(payload)) : undefined,
	});
	const text = await res.text();
	let messages = [];
	try {
		messages = res.headers.get('content-type')?.includes('event-stream')
			? text
					.split('\n')
					.filter((line) => line.startsWith('data: '))
					.map((line) => JSON.parse(line.slice(6)))
			: text
				? [JSON.parse(text)]
				: [];
	} catch {
		messages = [text];
	}
	return { status: res.status, headers: res.headers, body: messages.at(-1), messages };
}

/**
 * Get an OAuth access token limited to `scopes`, the way a third-party client
 * would: discovery, dynamic client registration, PKCE, consent as the owner.
 */
export async function mintOAuthToken(instance, scopes) {
	const getJson = async (url) => {
		const res = await fetch(url);
		if (!res.ok) throw new Error(`GET ${url} answered ${res.status}`);
		return await res.json();
	};
	const resource = await getJson(
		`${instance.baseUrl}/.well-known/oauth-protected-resource${MCP_PATH}`,
	);
	const server = await getJson(
		`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`,
	);
	const redirectUri = 'http://127.0.0.1:19999/callback';
	await instance.rest('/rest/mcp/oauth/allowed-redirect-uris', {
		method: 'PATCH',
		body: { uris: [redirectUri] },
	});

	const registration = await fetch(server.registration_endpoint, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			client_name: `MCP QA (${scopes.join(' ')})`,
			redirect_uris: [redirectUri],
			grant_types: ['authorization_code'],
			response_types: ['code'],
			token_endpoint_auth_method: 'none',
			resource: resource.resource,
		}),
	});
	const client = await registration.json();
	if (!registration.ok) {
		throw new Error(
			`Client registration answered ${registration.status}: ${JSON.stringify(client)}`,
		);
	}

	const verifier = randomBytes(32).toString('base64url');
	const authorizeUrl = new URL(server.authorization_endpoint);
	authorizeUrl.search = new URLSearchParams({
		response_type: 'code',
		client_id: client.client_id,
		redirect_uri: redirectUri,
		code_challenge: createHash('sha256').update(verifier).digest('base64url'),
		code_challenge_method: 'S256',
		scope: scopes.join(' '),
		resource: resource.resource,
	}).toString();
	const authorize = await fetch(authorizeUrl, {
		redirect: 'manual',
		headers: { cookie: instance.cookie },
	});
	const location = authorize.headers.get('location') ?? '';
	const flow = new URL(location, instance.baseUrl).searchParams.get('flow');
	if (!flow) {
		throw new Error(`Expected a consent redirect, got ${authorize.status} to "${location}"`);
	}

	const approve = await fetch(`${instance.baseUrl}/rest/consent/approve`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			cookie: mergeCookies(instance.cookie, cookiesFrom(authorize)),
		},
		body: JSON.stringify({ flow, approved: true, scopes }),
	});
	const approved = await approve.json();
	if (!approve.ok) {
		throw new Error(`Consent answered ${approve.status}: ${JSON.stringify(approved)}`);
	}
	const code = new URL(approved.data.redirectUrl).searchParams.get('code');

	const tokenRes = await fetch(server.token_endpoint, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			code,
			redirect_uri: redirectUri,
			client_id: client.client_id,
			code_verifier: verifier,
			resource: resource.resource,
		}),
	});
	const token = await tokenRes.json();
	if (!tokenRes.ok) {
		throw new Error(`Token exchange answered ${tokenRes.status}: ${JSON.stringify(token)}`);
	}
	return token.access_token;
}

let ajv;

/**
 * Validate `data` against a JSON schema (a tool's `outputSchema`, say).
 * Returns a list of readable problems, empty when it conforms.
 */
export function schemaErrors(schema, data) {
	if (!ajv) {
		// Tool schemas declare JSON Schema draft 2020-12.
		const Ajv = cliRequire('ajv/dist/2020');
		ajv = new (Ajv.default ?? Ajv)({ allErrors: true, strict: false });
	}
	const validate = ajv.compile(schema);
	if (validate(data)) return [];
	return validate.errors.map(
		(e) => `${e.instancePath || '$'} ${e.message} ${JSON.stringify(e.params)}`,
	);
}

/**
 * Lines in n8n's output that point at a server-side fault no MCP response
 * may have shown. Pass `ignore` for errors a scenario provoked on purpose.
 */
export function suspiciousLogLines(instance, { ignore = [] } = {}) {
	const fault =
		/unhandled|uncaught|TypeError|ReferenceError|RangeError|Cannot read propert|ECONNRESET|QueryFailedError/i;
	return instance
		.logs()
		.filter((line) => fault.test(line) && !ignore.some((pattern) => pattern.test(line)));
}

/** Collects named checks and prints one PASS/FAIL line each. */
export function createReport() {
	const checks = [];
	return {
		checks,
		check(name, ok, detail) {
			checks.push({ name, ok: Boolean(ok), detail });
			const shown =
				detail === undefined || typeof detail === 'string'
					? (detail ?? '')
					: JSON.stringify(detail);
			console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${shown ? ` | ${shown.slice(0, 600)}` : ''}`);
			return Boolean(ok);
		},
		/** Prints the totals and returns the failed checks. */
		summary() {
			const failed = checks.filter((c) => !c.ok);
			console.log(`\nTOTAL: ${checks.length - failed.length}/${checks.length} passed`);
			return failed;
		},
	};
}
