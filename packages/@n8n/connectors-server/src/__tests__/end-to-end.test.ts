import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type {
	CompleteConnectLinkResultDto,
	ConnectionDto,
	ConnectLinkDto,
	CreatedPersonalTokenDto,
	IntegrationToolsDto,
	ImportResultDto,
	N8nCredentialDto,
	N8nInstanceDto,
	OAuthDecisionDto,
	StartUpstreamOAuthResultDto,
	TestResultDto,
	ToolCallDto,
} from '@n8n/connectors-manifest';
import { CompactEncrypt, importJWK, type JWK } from 'jose';
import { z } from 'zod';

import type { Config } from '../config';
import { type ConnectorsServer, createServices } from '../server';

async function listen(server: Server, port = 0): Promise<string> {
	await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
	const address = server.address() as AddressInfo;
	return `127.0.0.1:${address.port}`;
}

async function freePort(): Promise<number> {
	const server = createServer();
	const host = await listen(server);
	await new Promise((resolve) => server.close(resolve));
	return Number(host.split(':')[1]);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) chunks.push(chunk as Buffer);
	const text = Buffer.concat(chunks).toString('utf8');
	return text ? JSON.parse(text) : undefined;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function text(result: unknown): string {
	return (result as { content: Array<{ text: string }> }).content[0].text;
}

describe('n8n Connectors end to end', () => {
	let dataDir: string;
	let connectors: ConnectorsServer;
	let base: string;
	let cookie = '';
	const servers: Server[] = [];
	const apiRequests: Array<{ url: string; auth?: string }> = [];
	let mcpAuthHeader: string | undefined;
	let upstreamConnectors: ConnectorsServer;
	let upstreamBase: string;
	let upstreamDataDir: string;

	/** A JSON client with its own session cookie. */
	const apiClient = (baseUrl: () => string) => {
		let sessionCookie = '';
		return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
			const response = await fetch(`${baseUrl()}${path}`, {
				method,
				headers: { 'content-type': 'application/json', cookie: sessionCookie },
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			const setCookie = response.headers.get('set-cookie');
			if (setCookie) sessionCookie = setCookie.split(';')[0];
			// Tests send the main server's session cookie with plain fetch calls too.
			if (baseUrl() === base) cookie = sessionCookie;
			const text = await response.text();
			if (!response.ok) throw new Error(`${method} ${path} → ${response.status}: ${text}`);
			return (text ? JSON.parse(text) : undefined) as T;
		};
	};
	const api = apiClient(() => base);
	const upstreamApi = apiClient(() => upstreamBase);

	const mcpClient = async (token: string) => {
		const client = new Client({ name: 'test', version: '1.0.0' });
		await client.connect(
			new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
				requestInit: { headers: { Authorization: `Bearer ${token}` } },
			}),
		);
		return client;
	};

	beforeAll(async () => {
		// A fake GitHub REST API.
		const githubApi = createServer(async (req, res) => {
			await readJson(req);
			apiRequests.push({ url: req.url ?? '', auth: req.headers.authorization });
			res.setHeader('content-type', 'application/json');
			if (req.headers.authorization !== 'Bearer good-token') {
				res.writeHead(401).end(JSON.stringify({ message: 'Bad credentials' }));
			} else if (req.url?.startsWith('/api/v3/user')) {
				res.end(JSON.stringify({ login: 'octocat' }));
			} else if (req.url?.startsWith('/api/v3/repos/n8n-io/n8n/issues')) {
				res.end(
					JSON.stringify([
						// oxlint-disable-next-line id-denylist
						{ number: 1, title: 'Bug', state: 'open', body: 'long', labels: [{ name: 'bug' }] },
					]),
				);
			} else {
				res.writeHead(404).end(JSON.stringify({ message: 'Not Found' }));
			}
		});
		const apiHost = await listen(githubApi);
		servers.push(githubApi);

		// A fake upstream MCP server.
		const upstream = createServer(async (req, res) => {
			mcpAuthHeader = req.headers.authorization;
			const mcp = new McpServer({ name: 'fake-github', version: '1.0.0' });
			mcp.registerTool(
				'search_code',
				{ description: 'Search code', inputSchema: { query: z.string() } },
				async ({ query }) => ({ content: [{ type: 'text', text: `found ${query}` }] }),
			);
			const transport = new StreamableHTTPServerTransport({
				sessionIdGenerator: undefined,
				enableJsonResponse: true,
			});
			await mcp.connect(transport);
			await transport.handleRequest(req, res, await readJson(req));
		});
		const mcpHost = await listen(upstream);
		servers.push(upstream);

		// Another n8n Connectors server plays a service whose MCP server uses OAuth.
		const upstreamPort = await freePort();
		upstreamBase = `http://127.0.0.1:${upstreamPort}`;
		upstreamDataDir = mkdtempSync(join(tmpdir(), 'connectors-upstream-'));
		upstreamConnectors = createServices({
			port: upstreamPort,
			publicUrl: upstreamBase,
			dataDir: upstreamDataDir,
			encryptionKey: 'upstream-key',
			uiDir: join(upstreamDataDir, 'no-ui'),
			requestTimeoutMs: 5000,
			maxResponseBytes: 1024 * 1024,
		});
		servers.push(upstreamConnectors.app.listen(upstreamPort, '127.0.0.1'));
		await new Promise((resolve) => setTimeout(resolve, 50));
		await upstreamApi('POST', '/api/auth/setup', {
			email: 'upstream@example.com',
			password: 'password123',
		});
		const oauthService = `${JSON.stringify({
			slug: 'fake-linear',
			version: '0.1.0',
			title: 'Fake Linear',
			description: 'Plan projects and track work in Fake Linear.',
			allowedHosts: [`127.0.0.1:${upstreamPort}`],
			auth: [{ id: 'oauth', type: 'mcpOAuth', title: 'Sign in' }],
			actions: [],
			mcp: { url: `${upstreamBase}/mcp`, transport: 'streamable-http', auth: ['oauth'] },
		})}\n`;

		// A private registry that points GitHub to the fakes.
		const overlay = `${JSON.stringify({
			slug: 'github',
			mode: 'patch',
			baseUrl: `http://${apiHost}/api/v3`,
			allowedHosts: [apiHost, mcpHost],
			mcp: {
				url: `http://${mcpHost}/mcp`,
				transport: 'streamable-http',
				auth: ['pat'],
				include: ['search_code'],
			},
		})}\n`;
		const index = JSON.stringify({
			protocolVersion: 1,
			name: 'test-overlay',
			integrations: [
				{
					slug: 'github',
					version: '0.1.0',
					path: 'github.json',
					sha256: sha256(overlay),
					kind: 'overlay',
				},
				{
					slug: 'fake-linear',
					version: '0.1.0',
					path: 'fake-linear.json',
					sha256: sha256(oauthService),
					kind: 'manifest',
				},
			],
		});
		const registry = createServer((req, res) => {
			if (req.url === '/index.json') res.end(index);
			else if (req.url === '/github.json') res.end(overlay);
			else if (req.url === '/fake-linear.json') res.end(oauthService);
			else res.writeHead(404).end();
		});
		const registryHost = await listen(registry);
		servers.push(registry);

		// OAuth needs the public URL when the app is created, so pick the port first.
		const port = await freePort();
		base = `http://127.0.0.1:${port}`;
		dataDir = mkdtempSync(join(tmpdir(), 'connectors-test-'));
		const config: Config = {
			port,
			publicUrl: base,
			dataDir,
			encryptionKey: 'test-key',
			uiDir: join(dataDir, 'no-ui'),
			requestTimeoutMs: 5000,
			maxResponseBytes: 1024 * 1024,
		};
		connectors = createServices(config);
		servers.push(connectors.app.listen(port, '127.0.0.1'));
		await new Promise((resolve) => setTimeout(resolve, 50));

		connectors.services.registry.ensureBuiltIn();
		await connectors.services.registry.refreshAll();
		await api('POST', '/api/auth/setup', { email: 'owner@example.com', password: 'password123' });
		await api('POST', '/api/registries', {
			name: 'Acme',
			url: `http://${registryHost}`,
			priority: 10,
		});
	});

	afterAll(async () => {
		await connectors.close();
		await upstreamConnectors.close();
		for (const server of servers) server.close();
		rmSync(dataDir, { recursive: true, force: true });
		rmSync(upstreamDataDir, { recursive: true, force: true });
	});

	it('rejects MCP requests without a token and points to the OAuth metadata', async () => {
		const response = await fetch(`${base}/mcp`, { method: 'POST', body: '{}' });
		expect(response.status).toBe(401);
		expect(response.headers.get('www-authenticate')).toContain(
			`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
		);
		const metadata = (await (
			await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)
		).json()) as { resource: string; authorization_servers: string[] };
		expect(metadata.resource).toBe(`${base}/mcp`);
		expect(metadata.authorization_servers).toEqual([`${base}/`]);
	});

	it('signs an agent in with OAuth and PKCE, and refreshes its token', async () => {
		const redirectUri = 'http://127.0.0.1:9/callbackUrl';
		const registration = (await (
			await fetch(`${base}/register`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					client_name: 'Test agent',
					redirect_uris: [redirectUri],
					token_endpoint_auth_method: 'none',
					grant_types: ['authorization_code', 'refresh_token'],
				}),
			})
		).json()) as { client_id: string };

		const verifier = randomBytes(32).toString('base64url');
		const challenge = createHash('sha256').update(verifier).digest('base64url');
		const authorize = new URL(`${base}/authorize`);
		authorize.search = new URLSearchParams({
			response_type: 'code',
			client_id: registration.client_id,
			redirect_uri: redirectUri,
			code_challenge: challenge,
			code_challenge_method: 'S256',
			state: 'xyz',
		}).toString();
		const redirect = await fetch(authorize, { redirect: 'manual' });
		expect(redirect.status).toBe(302);
		const requestId = new URL(redirect.headers.get('location') ?? '', base).searchParams.get(
			'request',
		);

		const request = await api<{ clientName: string; redirectUri: string }>(
			'GET',
			`/api/oauth/requests/${requestId}`,
		);
		expect(request).toMatchObject({ clientName: 'Test agent', redirectUri });

		const decision = await api<OAuthDecisionDto>(
			'POST',
			`/api/oauth/requests/${requestId}/approve`,
		);
		const callbackUrl = new URL(decision.redirectUrl);
		expect(callbackUrl.searchParams.get('state')).toBe('xyz');

		const token = async (params: Record<string, string>) =>
			await fetch(`${base}/token`, {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams({ client_id: registration.client_id, ...params }).toString(),
			});

		const wrongVerifier = await token({
			grant_type: 'authorization_code',
			code: callbackUrl.searchParams.get('code') ?? '',
			code_verifier: 'wrong'.repeat(10),
			redirect_uri: redirectUri,
		});
		expect(wrongVerifier.status).toBe(400);

		const tokens = (await (
			await token({
				grant_type: 'authorization_code',
				code: callbackUrl.searchParams.get('code') ?? '',
				code_verifier: verifier,
				redirect_uri: redirectUri,
			})
		).json()) as { access_token: string; refresh_token: string };

		const client = await mcpClient(tokens.access_token);
		const { tools } = await client.listTools();
		expect(tools.map((t) => t.name)).toEqual([
			'search_tools',
			'connect',
			'call_tool',
			'list_connections',
		]);
		await client.close();

		const refreshed = await token({
			grant_type: 'refresh_token',
			refresh_token: tokens.refresh_token,
		});
		expect(refreshed.status).toBe(200);
		const reused = await token({
			grant_type: 'refresh_token',
			refresh_token: tokens.refresh_token,
		});
		expect(reused.status).toBe(400);

		const agents = await api<Array<{ clientId: string; name: string }>>('GET', '/api/agents');
		expect(agents.map((a) => a.name)).toEqual(['Test agent']);
		await api('DELETE', `/api/agents/${registration.client_id}`);
		const revoked = await fetch(`${base}/mcp`, {
			method: 'POST',
			headers: {
				authorization: `Bearer ${tokens.access_token}`,
				'content-type': 'application/json',
			},
			body: '{}',
		});
		expect(revoked.status).toBe(401);
	});

	it('connects a service from the chat and runs its tools', async () => {
		const pat = await api<CreatedPersonalTokenDto>('POST', '/api/personal-tokens', {
			name: 'test',
		});
		const client = await mcpClient(pat.token);
		const call = async (name: string, args: Record<string, unknown> = {}) =>
			await client.callTool({ name, arguments: args });

		// Before connecting, search finds the tool in the whole catalog only.
		const all = JSON.parse(text(await call('search_tools', { query: 'github issues' }))) as {
			results: Array<{ name: string; connected: boolean }>;
		};
		expect(all.results[0]).toMatchObject({ name: 'github__list_issues', connected: false });
		const connectedOnly = JSON.parse(
			text(await call('search_tools', { query: 'issues', scope: 'connected' })),
		) as { results: unknown[]; hint: string };
		expect(connectedOnly.results).toEqual([]);

		// Calling a tool of a service that is not connected returns a connect link.
		const notConnected = await call('call_tool', {
			name: 'github__list_issues',
			arguments: { owner: 'n8n-io', repo: 'n8n' },
		});
		expect(notConnected.isError).toBe(true);
		expect(text(notConnected)).toContain(`${base}/connect/`);

		const connect = JSON.parse(text(await call('connect', { integration: 'github' }))) as {
			url: string;
		};
		const code = connect.url.split('/connect/')[1];
		expect((await api<ConnectLinkDto>('GET', `/api/connect-links/${code}`)).status).toBe('pending');

		const completed = await api<CompleteConnectLinkResultDto>(
			'POST',
			`/api/connect-links/${code}/complete`,
			{ mode: 'manual', authMethodId: 'pat', data: { token: 'good-token' } },
		);
		expect(completed.test.ok).toBe(true);
		expect(completed.connection.isActive).toBe(true);
		expect((await api<ConnectLinkDto>('GET', `/api/connect-links/${code}`)).status).toBe('used');
		await expect(
			api('POST', `/api/connect-links/${code}/complete`, {
				mode: 'manual',
				authMethodId: 'pat',
				data: { token: 'good-token' },
			}),
		).rejects.toThrow('410');

		// Now the tools run.
		const issues = await call('call_tool', {
			name: 'github__list_issues',
			arguments: { owner: 'n8n-io', repo: 'n8n' },
		});
		expect(issues.isError).toBeFalsy();
		expect(JSON.parse(text(issues))).toEqual([
			// oxlint-disable-next-line id-denylist
			{ number: 1, title: 'Bug', state: 'open', labels: [{ name: 'bug' }] },
		]);

		const connected = JSON.parse(
			text(await call('search_tools', { query: 'search code', scope: 'connected' })),
		) as { results: Array<{ name: string; inputSchema: unknown }> };
		expect(connected.results[0].name).toBe('github__mcp__search_code');
		expect(connected.results[0].inputSchema).toMatchObject({
			properties: { query: { type: 'string' } },
		});
		const search = await call('call_tool', {
			name: 'github__mcp__search_code',
			arguments: { query: 'NodeLoader' },
		});
		expect(text(search)).toBe('found NodeLoader');
		expect(mcpAuthHeader).toBe('Bearer good-token');

		// A disabled tool disappears from search and is rejected, with no reconnect.
		const settings = await api<IntegrationToolsDto>('PUT', '/api/tools/settings', {
			integrationSlug: 'github',
			changes: [{ key: 'action:list_issues', enabled: false }],
		});
		expect(settings.tools.find((t) => t.key === 'action:list_issues')?.enabled).toBe(false);
		const disabled = await call('call_tool', {
			name: 'github__list_issues',
			arguments: { owner: 'n8n-io', repo: 'n8n' },
		});
		expect(text(disabled)).toContain('disabled this tool');
		const afterDisable = JSON.parse(text(await call('search_tools', { query: 'list issues' }))) as {
			results: Array<{ name: string }>;
		};
		expect(afterDisable.results.map((r) => r.name)).not.toContain('github__list_issues');
		await api('PUT', '/api/tools/settings', {
			integrationSlug: 'github',
			changes: [{ key: 'action:list_issues', enabled: true }],
		});

		// A new connection stays inactive until the user turns it on. Calls use the active one.
		const first = completed.connection;
		const second = await api<ConnectionDto>('POST', '/api/connections', {
			name: 'Second',
			integrationSlug: 'github',
			authMethodId: 'pat',
			data: { token: 'bad-token' },
		});
		expect(second.isActive).toBe(false);
		await api('PATCH', `/api/connections/${second.id}`, { isActive: true });
		const activeStates = async () =>
			(await api<ConnectionDto[]>('GET', '/api/connections')).map((c) => [c.name, c.isActive]);
		expect(await activeStates()).toEqual([
			['GitHub', false],
			['Second', true],
		]);
		const withBad = await call('call_tool', {
			name: 'github__list_issues',
			arguments: { owner: 'n8n-io', repo: 'n8n' },
		});
		expect(text(withBad)).toContain('401');

		// With no active connection, the service is turned off and no connect link is offered.
		await api('PATCH', `/api/connections/${second.id}`, { isActive: false });
		const turnedOff = await call('call_tool', {
			name: 'github__list_issues',
			arguments: { owner: 'n8n-io', repo: 'n8n' },
		});
		expect(turnedOff.isError).toBe(true);
		expect(text(turnedOff)).toContain('turned GitHub off');
		expect(text(turnedOff)).not.toContain('/connect/');
		const offSearch = JSON.parse(text(await call('search_tools', { query: 'list issues' }))) as {
			results: Array<{ name: string; connected: boolean; turnedOff?: boolean }>;
		};
		expect(offSearch.results[0]).toMatchObject({ connected: false, turnedOff: true });
		const offConnected = JSON.parse(
			text(await call('search_tools', { query: 'issues', scope: 'connected' })),
		) as { results: unknown[] };
		expect(offConnected.results).toEqual([]);
		const offList = JSON.parse(text(await call('list_connections'))) as {
			connections: Array<{ integration: string; active: boolean }>;
		};
		expect(offList.connections).toMatchObject([{ integration: 'github', active: false }]);
		const tools = await api<IntegrationToolsDto>('GET', '/api/tools?integration=github');
		expect(tools).toMatchObject({ connected: false, activeConnectionId: null, connectionCount: 2 });

		// The agent can still ask for a connect link. The page names no active connection.
		const offLink = JSON.parse(text(await call('connect', { integration: 'github' }))) as {
			url: string;
		};
		const offCode = offLink.url.split('/connect/')[1];
		expect(
			(await api<ConnectLinkDto>('GET', `/api/connect-links/${offCode}`)).activeConnectionName,
		).toBeNull();

		await api('PATCH', `/api/connections/${first.id}`, { isActive: true });
		const replaceLink = JSON.parse(text(await call('connect', { integration: 'github' }))) as {
			connected: boolean;
		};
		expect(replaceLink.connected).toBe(true);
		expect(
			(await api<ConnectLinkDto>('GET', `/api/connect-links/${offCode}`)).activeConnectionName,
		).toBe('GitHub');

		// A connection from a connect link replaces the active connection.
		const replacement = await api<CompleteConnectLinkResultDto>(
			'POST',
			`/api/connect-links/${offCode}/complete`,
			{ mode: 'manual', name: 'Replacement', authMethodId: 'pat', data: { token: 'good-token' } },
		);
		expect(await activeStates()).toEqual([
			['GitHub', false],
			['Second', false],
			['Replacement', true],
		]);

		// Deleting the active connection does not turn on another one.
		await api('DELETE', `/api/connections/${replacement.connection.id}`);
		expect(await activeStates()).toEqual([
			['GitHub', false],
			['Second', false],
		]);
		await api('DELETE', `/api/connections/${first.id}`);
		await api('DELETE', `/api/connections/${second.id}`);
		const listed = JSON.parse(text(await call('list_connections'))) as { connections: unknown[] };
		expect(listed.connections).toEqual([]);
		await client.close();

		const activity = await api<ToolCallDto[]>('GET', '/api/activity?agent=Token%3A%20test');
		expect(activity.map((a) => [a.tool, a.status])).toEqual([
			['github__list_issues', 'error'],
			['github__list_issues', 'error'],
			['github__list_issues', 'error'],
			['github__mcp__search_code', 'success'],
			['github__list_issues', 'success'],
			['github__list_issues', 'error'],
		]);
		expect(activity[0].agentName).toBe('Token: test');

		await api('DELETE', `/api/personal-tokens/${pat.id}`);
		const revoked = await fetch(`${base}/mcp`, {
			method: 'POST',
			headers: { authorization: `Bearer ${pat.token}`, 'content-type': 'application/json' },
			body: '{}',
		});
		expect(revoked.status).toBe(401);
	});

	it('connects a service with OAuth from a connect link', async () => {
		const pat = await api<CreatedPersonalTokenDto>('POST', '/api/personal-tokens', {
			name: 'oauth',
		});
		const client = await mcpClient(pat.token);
		const call = async (name: string, args: Record<string, unknown> = {}) =>
			await client.callTool({ name, arguments: args });

		// Before anyone connects, the tools are unknown, so search returns the service.
		const before = JSON.parse(
			text(await call('search_tools', { query: 'fake linear projects' })),
		) as {
			results: unknown[];
			services: Array<{ integration: string }>;
		};
		expect(before.services.map((s) => s.integration)).toContain('fake-linear');

		const connect = JSON.parse(text(await call('connect', { integration: 'fake-linear' }))) as {
			url: string;
		};
		const code = connect.url.split('/connect/')[1];

		// The user starts the sign-in on the connect page.
		const start = async () =>
			await api<StartUpstreamOAuthResultDto>('POST', '/api/upstream-oauth/start', {
				integrationSlug: 'fake-linear',
				authMethodId: 'oauth',
				connectLinkCode: code,
				returnPath: `/connect/${code}`,
			});
		const { authorizationUrl } = await start();
		expect(authorizationUrl.startsWith(`${upstreamBase}/authorize?`)).toBe(true);
		expect(new URL(authorizationUrl).searchParams.get('code_challenge_method')).toBe('S256');

		// The service asks the user to approve n8n Connectors, then returns to the callback.
		const approvePage = await fetch(authorizationUrl, { redirect: 'manual' });
		const requestId = new URL(
			approvePage.headers.get('location') ?? '',
			upstreamBase,
		).searchParams.get('request');
		const request = await upstreamApi<{ clientName: string }>(
			'GET',
			`/api/oauth/requests/${requestId}`,
		);
		expect(request.clientName).toBe('n8n Connectors');
		const decision = await upstreamApi<OAuthDecisionDto>(
			'POST',
			`/api/oauth/requests/${requestId}/approve`,
		);
		expect(decision.redirectUrl.startsWith(`${base}/oauth/upstream/callback?`)).toBe(true);

		// The callback needs the session of the user who started the sign-in.
		const withoutSession = await fetch(decision.redirectUrl, { redirect: 'manual' });
		expect(withoutSession.headers.get('location')).toContain('oauthError=');

		// The callback worked once, so start again.
		const second = await start();
		const approvePage2 = await fetch(second.authorizationUrl, { redirect: 'manual' });
		const requestId2 = new URL(
			approvePage2.headers.get('location') ?? '',
			upstreamBase,
		).searchParams.get('request');
		const decision2 = await upstreamApi<OAuthDecisionDto>(
			'POST',
			`/api/oauth/requests/${requestId2}/approve`,
		);
		const callbackResponse = await fetch(decision2.redirectUrl, {
			redirect: 'manual',
			headers: { cookie },
		});
		expect(callbackResponse.status).toBe(302);
		const returned = new URL(callbackResponse.headers.get('location') ?? '', base);
		expect(returned.pathname).toBe(`/connect/${code}`);
		expect(returned.searchParams.get('oauth')).toBe('connected');

		// A used callback does not work again.
		const reused = await fetch(decision2.redirectUrl, { redirect: 'manual', headers: { cookie } });
		expect(reused.headers.get('location')).toContain('oauthError=');

		// n8n Connectors registered itself once and reused the registration.
		const upstreamAgents = await upstreamApi<Array<{ clientId: string; name: string }>>(
			'GET',
			'/api/agents',
		);
		expect(upstreamAgents.map((a) => a.name)).toEqual(['n8n Connectors']);

		expect((await api<ConnectLinkDto>('GET', `/api/connect-links/${code}`)).status).toBe('used');
		const connection = (await api<ConnectionDto[]>('GET', '/api/connections')).find(
			(c) => c.integrationSlug === 'fake-linear',
		);
		expect(connection).toMatchObject({
			name: 'Fake Linear',
			isActive: true,
			lastTestStatus: 'ok',
			fields: {},
			secretFieldsSet: [],
		});

		// The agent finds and runs the service's tools with the OAuth token.
		const found = JSON.parse(
			text(await call('search_tools', { query: 'list connections', scope: 'connected' })),
		) as { results: Array<{ name: string }> };
		expect(found.results.map((r) => r.name)).toContain('fake_linear__mcp__list_connections');
		const listed = await call('call_tool', { name: 'fake_linear__mcp__list_connections' });
		expect(listed.isError).toBeFalsy();
		expect(JSON.parse(text(listed))).toEqual({ connections: [] });

		// The tool list is cached, so a turned-off service still shows its tools in search.
		await api('PATCH', `/api/connections/${connection?.id}`, { isActive: false });
		const cached = JSON.parse(
			text(await call('search_tools', { query: 'list connections', integration: 'fake-linear' })),
		) as { results: Array<{ name: string; turnedOff?: boolean }>; services?: unknown[] };
		expect(cached.results[0]).toMatchObject({
			name: 'fake_linear__mcp__list_connections',
			turnedOff: true,
		});
		expect(cached.services).toBeUndefined();
		await api('PATCH', `/api/connections/${connection?.id}`, { isActive: true });

		// When the service revokes the tokens, the agent gets a link to connect again.
		await upstreamApi('DELETE', `/api/agents/${upstreamAgents[0].clientId}`);
		const expired = await call('call_tool', { name: 'fake_linear__mcp__list_connections' });
		expect(expired.isError).toBe(true);
		expect(text(expired)).toContain('sign-in to Fake Linear expired');
		expect(text(expired)).toContain(`${base}/connect/`);

		// OAuth methods cannot be created with fields.
		await expect(
			api('POST', '/api/connections', {
				name: 'x',
				integrationSlug: 'fake-linear',
				authMethodId: 'oauth',
				data: { token: 'x' },
			}),
		).rejects.toThrow('needs a sign-in in the browser');
		await client.close();
	});

	it('connects an n8n instance with OAuth and imports its credentials', async () => {
		// A fake n8n: an OAuth authorization server, and the public API as the protected resource.
		let n8n = '';
		const codes = new Map<string, { challenge: string; redirectUri: string }>();
		const valid = { access: new Set<string>(), refresh: new Set<string>() };
		const seen: { scope?: string | null; resource?: string | null; refreshes: number } = {
			refreshes: 0,
		};
		const issue = () => {
			const access = randomBytes(8).toString('hex');
			const refresh = randomBytes(8).toString('hex');
			valid.access.add(access);
			valid.refresh.add(refresh);
			return {
				access_token: access,
				refresh_token: refresh,
				token_type: 'Bearer',
				expires_in: 3600,
			};
		};
		const fakeN8n = createServer(async (req, res) => {
			const url = new URL(req.url ?? '/', n8n);
			const json = (status: number, body: unknown) =>
				res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
			if (url.pathname === '/.well-known/oauth-protected-resource/api/v1') {
				return json(200, { resource: `${n8n}/api/v1`, authorization_servers: [n8n] });
			}
			if (url.pathname === '/.well-known/oauth-authorization-server') {
				return json(200, {
					issuer: n8n,
					authorization_endpoint: `${n8n}/authorize`,
					token_endpoint: `${n8n}/token`,
					registration_endpoint: `${n8n}/register`,
					response_types_supported: ['code'],
					grant_types_supported: ['authorization_code', 'refresh_token'],
					code_challenge_methods_supported: ['S256'],
					token_endpoint_auth_methods_supported: ['none'],
				});
			}
			if (url.pathname === '/register') {
				const body = (await readJson(req)) as Record<string, unknown>;
				return json(201, { ...body, client_id: 'connectors-client' });
			}
			if (url.pathname === '/authorize') {
				// The user allows access on the consent page.
				seen.scope = url.searchParams.get('scope');
				seen.resource = url.searchParams.get('resource');
				const code = randomBytes(8).toString('hex');
				const redirectUri = url.searchParams.get('redirect_uri') ?? '';
				codes.set(code, { challenge: url.searchParams.get('code_challenge') ?? '', redirectUri });
				const back = new URL(redirectUri);
				back.searchParams.set('code', code);
				back.searchParams.set('state', url.searchParams.get('state') ?? '');
				return res.writeHead(302, { location: back.href }).end();
			}
			if (url.pathname === '/token') {
				const chunks: Buffer[] = [];
				for await (const chunk of req) chunks.push(chunk as Buffer);
				const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
				if (form.get('grant_type') === 'authorization_code') {
					const pending = codes.get(form.get('code') ?? '');
					codes.delete(form.get('code') ?? '');
					const challenge = createHash('sha256')
						.update(form.get('code_verifier') ?? '')
						.digest('base64url');
					if (!pending || pending.challenge !== challenge) {
						return json(400, { error: 'invalid_grant' });
					}
					return json(200, issue());
				}
				const refresh = form.get('refresh_token') ?? '';
				if (!valid.refresh.delete(refresh)) return json(400, { error: 'invalid_grant' });
				seen.refreshes += 1;
				return json(200, issue());
			}
			const token = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
			if (!valid.access.has(token)) {
				res.setHeader(
					'www-authenticate',
					`Bearer resource_metadata="${n8n}/.well-known/oauth-protected-resource/api/v1"`,
				);
				return json(401, { message: 'Unauthorized' });
			}
			if (url.pathname === '/api/v1/credentials') {
				return json(200, {
					data: [{ id: 'cred-1', name: 'Work GitHub', type: 'connectorsGithubPatApi' }],
					nextCursor: null,
				});
			}
			if (url.pathname === '/api/v1/credentials/export') {
				const body = (await readJson(req)) as { recipientPublicKey: JWK };
				const key = await importJWK(body.recipientPublicKey, 'ECDH-ES+A256KW');
				const jwe = await new CompactEncrypt(
					new TextEncoder().encode(JSON.stringify({ token: 'good-token' })),
				)
					.setProtectedHeader({ alg: 'ECDH-ES+A256KW', enc: 'A256GCM' })
					.encrypt(key);
				return json(200, {
					data: [{ id: 'cred-1', name: 'Work GitHub', type: 'connectorsGithubPatApi', jwe }],
				});
			}
			return json(404, { message: 'Not found' });
		});
		n8n = `http://${await listen(fakeN8n)}`;
		servers.push(fakeN8n);

		const signIn = async (body: Record<string, unknown>) => {
			const { authorizationUrl } = await api<StartUpstreamOAuthResultDto>(
				'POST',
				'/api/n8n-instances/start-oauth',
				body,
			);
			const consent = await fetch(authorizationUrl, { redirect: 'manual' });
			const callbackResponse = await fetch(consent.headers.get('location') ?? '', {
				redirect: 'manual',
				headers: { cookie },
			});
			return new URL(callbackResponse.headers.get('location') ?? '', base);
		};

		// The user enters only the URL, then allows access in n8n.
		const returned = await signIn({ url: `${n8n}/` });
		expect(returned.pathname).toBe('/connections');
		expect(returned.searchParams.get('oauth')).toBe('connected');
		expect(seen).toMatchObject({
			scope: 'credential:list credential:export',
			resource: `${n8n}/api/v1`,
		});
		const instanceId = returned.searchParams.get('instance');
		const instances = await api<N8nInstanceDto[]>('GET', '/api/n8n-instances');
		expect(instances).toMatchObject([
			{ id: instanceId, name: new URL(n8n).host, url: n8n, authType: 'oauth' },
		]);

		// The user still chooses which credentials to import.
		expect(await api<TestResultDto>('POST', `/api/n8n-instances/${instanceId}/test`)).toEqual({
			ok: true,
			message: null,
		});
		const credentials = await api<N8nCredentialDto[]>(
			'GET',
			`/api/n8n-instances/${instanceId}/credentials`,
		);
		expect(credentials).toMatchObject([{ id: 'cred-1', integrationSlug: 'github' }]);

		// An expired access token is refreshed, and the request is sent again.
		valid.access.clear();
		const imported = await api<ImportResultDto>('POST', `/api/n8n-instances/${instanceId}/import`, {
			credentialIds: ['cred-1'],
		});
		expect(seen.refreshes).toBe(1);
		expect(imported.errors).toEqual([]);
		expect(imported.imported[0].connection.name).toBe(`Work GitHub (from ${new URL(n8n).host})`);
		expect(imported.imported[0].test.ok).toBe(true);

		// When n8n revokes the access, the user is asked to reconnect. A 401 would end the UI session.
		valid.access.clear();
		valid.refresh.clear();
		await expect(api('GET', `/api/n8n-instances/${instanceId}/credentials`)).rejects.toThrow(
			/→ 409: .*Reconnect the n8n instance/,
		);

		// Reconnecting signs in again for the same instance.
		const again = await signIn({ url: n8n, instanceId, returnPath: '/connect/abc?mode=n8n' });
		expect(again.pathname).toBe('/connect/abc');
		expect(again.searchParams.get('mode')).toBe('n8n');
		expect(again.searchParams.get('instance')).toBe(instanceId);
		expect(await api<N8nInstanceDto[]>('GET', '/api/n8n-instances')).toHaveLength(1);
		expect(
			await api<N8nCredentialDto[]>('GET', `/api/n8n-instances/${instanceId}/credentials`),
		).toHaveLength(1);

		await api('DELETE', `/api/connections/${imported.imported[0].connection.id}`);
		await api('DELETE', `/api/n8n-instances/${instanceId}`);
	});
});
