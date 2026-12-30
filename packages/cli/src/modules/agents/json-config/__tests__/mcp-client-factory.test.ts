import type { CredentialProvider } from '@n8n/agents';
import { AI_GATEWAY_MANAGED_TAG, type AgentJsonMcpServerConfig } from '@n8n/api-types';
import type { CustomFetch } from '@n8n/backend-network';
import { mock } from 'vitest-mock-extended';
import { OperationalError, UserError } from '@n8n/errors';

import { resolveMcpRegistryConnection } from '@/modules/mcp-registry/mcp-registry-connection';
import { pairAiGatewayServers } from '@/modules/mcp-registry/registry/mcp-registry-ai-gateway';
import {
	firecrawlAiGatewayMockServer,
	firecrawlMockServer,
} from '@/modules/mcp-registry/registry/mock-servers';
import type { OauthService } from '@/oauth/oauth.service';

import {
	buildMcpClientForServer,
	listMcpServerTools,
	type AiGatewayMcpCredentialResolver,
} from '../mcp-client-factory';

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

const mcpClientCtor = vi.fn();
const listToolsMock = vi.fn();
const closeMock = vi.fn();
const getConnectionFailuresMock = vi.fn();
vi.mock('@n8n/agents', () => ({
	McpClient: vi.fn(function (configs: unknown) {
		mcpClientCtor(configs);
		return {
			configs,
			close: closeMock,
			listTools: listToolsMock,
			getConnectionFailures: getConnectionFailuresMock,
		};
	}),
}));

// Stands in for the proxy-aware transport fetch the caller injects via deps.
const proxyFetchMock = vi.fn();
const proxyFetch = ((...args: unknown[]) => proxyFetchMock(...args)) as unknown as CustomFetch;

function headersToCaseInsensitiveRecord(headers: HeadersInit | undefined): Record<string, string> {
	const values = Object.fromEntries(new Headers(headers).entries());
	return new Proxy(values, {
		get: (target, property) => {
			if (typeof property !== 'string') return Reflect.get(target, property);
			return target[property] ?? target[property.toLowerCase()];
		},
	});
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeServer(overrides: Partial<AgentJsonMcpServerConfig> = {}): AgentJsonMcpServerConfig {
	return {
		name: 'srv',
		url: 'https://example.test/mcp',
		transport: 'streamableHttp',
		authentication: 'none',
		...overrides,
	} as AgentJsonMcpServerConfig;
}

function makeOk(): Response {
	return new Response('ok', { status: 200 });
}

function make401(): Response {
	return new Response('unauthorized', { status: 401 });
}

// ---------------------------------------------------------------------------
// buildMcpClientForServer — header derivation per auth type
// ---------------------------------------------------------------------------

describe('buildMcpClientForServer — header derivation', () => {
	beforeEach(() => {
		mcpClientCtor.mockReset();
		proxyFetchMock.mockReset();
		proxyFetchMock.mockResolvedValue(makeOk());
	});

	async function captureInitialHeaders(server: AgentJsonMcpServerConfig, resolved: unknown) {
		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue(resolved as never);
		const oauthService = mock<OauthService>();

		await buildMcpClientForServer(server, {
			credentialProvider,
			oauthService,
			projectId: 'proj-1',
			proxyFetch,
		});

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ fetch: typeof fetch }>];
		const fetchFn = configs[0].fetch;
		await fetchFn('https://example.test/mcp');
		const [, init] = proxyFetchMock.mock.calls[0] as [unknown, RequestInit];
		return headersToCaseInsensitiveRecord(init.headers);
	}

	it('sends no auth headers for authentication: "none"', async () => {
		const headers = await captureInitialHeaders(makeServer({ authentication: 'none' }), null);
		expect(headers.Authorization).toBeUndefined();
	});

	it('sends a Bearer header for bearerAuth', async () => {
		const headers = await captureInitialHeaders(
			makeServer({ authentication: 'bearerAuth', credential: 'cred-1' }),
			{ token: 'tok123' },
		);
		expect(headers.Authorization).toBe('Bearer tok123');
	});

	it('sends the configured name/value pair for headerAuth', async () => {
		const headers = await captureInitialHeaders(
			makeServer({ authentication: 'headerAuth', credential: 'cred-1' }),
			{ name: 'X-Api-Key', value: 'secret' },
		);
		expect(headers['X-Api-Key']).toBe('secret');
	});

	it('flattens the values array for multipleHeadersAuth', async () => {
		const headers = await captureInitialHeaders(
			makeServer({ authentication: 'multipleHeadersAuth', credential: 'cred-1' }),
			{
				headers: {
					values: [
						{ name: 'X-One', value: 'one' },
						{ name: 'X-Two', value: 'two' },
					],
				},
			},
		);
		expect(headers['X-One']).toBe('one');
		expect(headers['X-Two']).toBe('two');
	});

	it('uses oauthTokenData.access_token for mcpOAuth2Api', async () => {
		const headers = await captureInitialHeaders(
			makeServer({ authentication: 'mcpOAuth2Api', credential: 'cred-1' }),
			{ oauthTokenData: { access_token: 'oauth-token' } },
		);
		expect(headers.Authorization).toBe('Bearer oauth-token');
	});
});

// ---------------------------------------------------------------------------
// buildMcpClientForServer — OAuth2 refresh path
// ---------------------------------------------------------------------------

describe('buildMcpClientForServer — OAuth2 refresh on 401', () => {
	beforeEach(() => {
		mcpClientCtor.mockReset();
		proxyFetchMock.mockReset();
	});

	it('invokes oauthService.refreshOAuth2CredentialById once on 401 and retries with the refreshed header', async () => {
		proxyFetchMock.mockResolvedValueOnce(make401()).mockResolvedValueOnce(makeOk());

		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue({
			oauthTokenData: { access_token: 'stale-token' },
		} as never);

		const oauthService = mock<OauthService>();
		oauthService.refreshOAuth2CredentialById.mockResolvedValue({
			headers: { Authorization: 'Bearer fresh-token' },
		});

		await buildMcpClientForServer(
			makeServer({ authentication: 'mcpOAuth2Api', credential: 'cred-1' }),
			{ credentialProvider, oauthService, projectId: 'proj-1', proxyFetch },
		);

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ fetch: typeof fetch }>];
		const fetchFn = configs[0].fetch;
		const res = await fetchFn('https://example.test/mcp');

		expect(res.status).toBe(200);
		expect(oauthService.refreshOAuth2CredentialById).toHaveBeenCalledWith('cred-1', 'proj-1', {
			accessToken: 'stale-token',
		});
		// First call uses the stale header, second uses the refreshed one.
		const [, firstInit] = proxyFetchMock.mock.calls[0] as [unknown, RequestInit];
		const [, secondInit] = proxyFetchMock.mock.calls[1] as [unknown, RequestInit];
		expect(new Headers(firstInit.headers).get('authorization')).toBe('Bearer stale-token');
		expect(new Headers(secondInit.headers).get('authorization')).toBe('Bearer fresh-token');
	});

	it('refreshes an expiring OAuth2 token before the first request', async () => {
		proxyFetchMock.mockResolvedValue(makeOk());

		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue({
			oauthTokenData: {
				access_token: 'stale-token',
				refresh_token: 'refresh-token',
				expires_in: 3600,
				n8n_expires_at: String(Date.now() + 60_000),
			},
		} as never);

		const oauthService = mock<OauthService>();
		oauthService.refreshOAuth2CredentialById.mockResolvedValue({
			headers: { Authorization: 'Bearer fresh-token' },
			expiresAt: Date.now() + 60_000,
			expiresInSeconds: 60,
		});

		await buildMcpClientForServer(
			makeServer({ authentication: 'mcpOAuth2Api', credential: 'cred-1' }),
			{ credentialProvider, oauthService, projectId: 'proj-1', proxyFetch },
		);

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ fetch: typeof fetch }>];
		await configs[0].fetch('https://example.test/mcp');
		await configs[0].fetch('https://example.test/mcp');

		expect(oauthService.refreshOAuth2CredentialById).toHaveBeenCalledTimes(1);
		expect(proxyFetchMock).toHaveBeenCalledTimes(2);
		for (const [, init] of proxyFetchMock.mock.calls as Array<[unknown, RequestInit]>) {
			expect(new Headers(init.headers).get('authorization')).toBe('Bearer fresh-token');
		}
	});

	it('refreshes an expiring client credentials token before the first request', async () => {
		proxyFetchMock.mockResolvedValue(makeOk());
		const expiresAt = Date.now() + 60_000;
		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue({
			grantType: 'clientCredentials',
			oauthTokenData: {
				access_token: 'stale-token',
				expires_in: 3600,
				n8n_expires_at: String(expiresAt),
			},
		} as never);

		const oauthService = mock<OauthService>();
		oauthService.refreshOAuth2CredentialById.mockResolvedValue({
			headers: { Authorization: 'Bearer fresh-token' },
			expiresAt: Date.now() + 3_600_000,
			expiresInSeconds: 3600,
		});

		await buildMcpClientForServer(
			makeServer({ authentication: 'mcpOAuth2Api', credential: 'cred-1' }),
			{ credentialProvider, oauthService, projectId: 'proj-1', proxyFetch },
		);

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ fetch: typeof fetch }>];
		await configs[0].fetch('https://example.test/mcp');

		expect(oauthService.refreshOAuth2CredentialById).toHaveBeenCalledWith('cred-1', 'proj-1', {
			accessToken: 'stale-token',
			expiresAt,
		});
		expect(proxyFetchMock).toHaveBeenCalledTimes(1);
	});

	it('does NOT call refreshOAuth2CredentialById for non-OAuth2 auth schemes', async () => {
		proxyFetchMock.mockResolvedValueOnce(make401());

		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue({ token: 'static' } as never);

		const oauthService = mock<OauthService>();

		await buildMcpClientForServer(
			makeServer({ authentication: 'bearerAuth', credential: 'cred-1' }),
			{ credentialProvider, oauthService, projectId: 'proj-1', proxyFetch },
		);

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ fetch: typeof fetch }>];
		await configs[0].fetch('https://example.test/mcp');

		expect(oauthService.refreshOAuth2CredentialById).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// buildMcpClientForServer — SDK config mapping
// ---------------------------------------------------------------------------

describe('buildMcpClientForServer — SDK config mapping', () => {
	beforeEach(() => {
		mcpClientCtor.mockReset();
		proxyFetchMock.mockReset();
	});

	it('forwards tool and lifecycle options to the SDK config', async () => {
		const credentialProvider = mock<CredentialProvider>();
		const oauthService = mock<OauthService>();
		const onToolCallSettled = vi.fn();

		await buildMcpClientForServer(
			makeServer({
				transport: 'sse',
				toolPermissions: {
					categories: { read: 'blocked', write: 'blocked' },
					tools: { echo: 'always_allow', create: 'require_approval' },
				},
				connectionTimeoutMs: 5_000,
			}),
			{
				credentialProvider,
				oauthService,
				projectId: 'proj-1',
				proxyFetch,
				onToolCallSettled,
			},
		);

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<Record<string, unknown>>];
		expect(configs).toHaveLength(1);
		expect(configs[0]).toMatchObject({
			name: 'srv',
			url: 'https://example.test/mcp',
			transport: 'sse',
			connectionTimeoutMs: 5_000,
			onToolCallSettled,
		});
		expect(typeof configs[0].fetch).toBe('function');
		const configureTools = configs[0].configureTools;
		expect(configureTools).toBeTypeOf('function');
		expect(
			(configureTools as (tools: Array<{ name: string }>) => unknown)([
				{ name: 'echo' },
				{ name: 'create' },
				{ name: 'other' },
			]),
		).toEqual({
			toolFilter: { mode: 'exclude', tools: ['other'] },
			requireApproval: ['create'],
		});
	});

	it('blocks tools by server-prefixed key and raw key', async () => {
		await buildMcpClientForServer(
			makeServer({
				toolPermissions: {
					categories: { read: 'always_allow', write: 'always_allow' },
					tools: {
						srv_list_collections: 'blocked',
						get_collection: 'blocked',
						typo_tool: 'blocked',
					},
				},
			}),
			{
				credentialProvider: mock<CredentialProvider>(),
				oauthService: mock<OauthService>(),
				projectId: 'proj-1',
				proxyFetch,
			},
		);

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<Record<string, unknown>>];
		const configureTools = configs[0].configureTools as (tools: Array<{ name: string }>) => unknown;
		expect(
			configureTools([
				{ name: 'list_collections' },
				{ name: 'get_collection' },
				{ name: 'search' },
			]),
		).toEqual({
			toolFilter: { mode: 'exclude', tools: ['list_collections', 'get_collection'] },
			requireApproval: [],
		});
	});

	it('omits configureTools from the SDK config when tool permissions are not provided', async () => {
		const credentialProvider = mock<CredentialProvider>();
		const oauthService = mock<OauthService>();

		await buildMcpClientForServer(makeServer(), {
			credentialProvider,
			oauthService,
			projectId: 'proj-1',
			proxyFetch,
		});

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<Record<string, unknown>>];
		expect(configs[0]).not.toHaveProperty('configureTools');
	});

	it('marks tool configuration as non-interrupting only when the runtime cannot suspend', async () => {
		const credentialProvider = mock<CredentialProvider>();
		const oauthService = mock<OauthService>();
		const server = makeServer({
			toolPermissions: { categories: { read: 'always_allow', write: 'always_allow' } },
		});
		const deps = { credentialProvider, oauthService, projectId: 'proj-1', proxyFetch };

		await buildMcpClientForServer(server, { ...deps, nonInterrupting: true });
		await buildMcpClientForServer(server, deps);

		const [inlineConfigs] = mcpClientCtor.mock.calls[0] as [Array<Record<string, unknown>>];
		const [defaultConfigs] = mcpClientCtor.mock.calls[1] as [Array<Record<string, unknown>>];
		expect(inlineConfigs[0]).toMatchObject({ configureToolsNonInterrupting: true });
		expect(defaultConfigs[0]).not.toHaveProperty('configureToolsNonInterrupting');
	});

	it('omits connectionTimeoutMs from the SDK config when not provided', async () => {
		const credentialProvider = mock<CredentialProvider>();
		const oauthService = mock<OauthService>();

		await buildMcpClientForServer(makeServer(), {
			credentialProvider,
			oauthService,
			projectId: 'proj-1',
			proxyFetch,
		});

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<Record<string, unknown>>];
		expect(configs[0]).not.toHaveProperty('connectionTimeoutMs');
	});

	it('forwards onConnectionFailed to the SDK config when provided', async () => {
		const credentialProvider = mock<CredentialProvider>();
		const oauthService = mock<OauthService>();
		const onConnectionFailed = vi.fn();

		await buildMcpClientForServer(makeServer(), {
			credentialProvider,
			oauthService,
			projectId: 'proj-1',
			proxyFetch,
			onConnectionFailed,
		});

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<Record<string, unknown>>];
		expect(typeof configs[0].onConnectionFailed).toBe('function');
		// Invoking the wired callback forwards to the observer.
		(configs[0].onConnectionFailed as (event: { server: string; error: string }) => void)({
			server: 'srv',
			error: 'boom',
		});
		expect(onConnectionFailed).toHaveBeenCalledWith({ server: 'srv', error: 'boom' });
	});

	it('omits onConnectionFailed from the SDK config when not provided', async () => {
		const credentialProvider = mock<CredentialProvider>();
		const oauthService = mock<OauthService>();

		await buildMcpClientForServer(makeServer(), {
			credentialProvider,
			oauthService,
			projectId: 'proj-1',
			proxyFetch,
		});

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<Record<string, unknown>>];
		expect(configs[0]).not.toHaveProperty('onConnectionFailed');
	});
});

// ---------------------------------------------------------------------------
// buildMcpClientForServer — auth header edge cases
// ---------------------------------------------------------------------------

describe('buildMcpClientForServer — auth header edge cases', () => {
	beforeEach(() => {
		mcpClientCtor.mockReset();
		proxyFetchMock.mockReset();
		proxyFetchMock.mockResolvedValue(new Response('ok', { status: 200 }));
	});

	async function captureInitialHeaders(server: AgentJsonMcpServerConfig, resolved: unknown) {
		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue(resolved as never);
		const oauthService = mock<OauthService>();

		await buildMcpClientForServer(server, {
			credentialProvider,
			oauthService,
			projectId: 'proj-1',
			proxyFetch,
		});

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ fetch: typeof fetch }>];
		await configs[0].fetch('https://example.test/mcp');
		const [, init] = proxyFetchMock.mock.calls[0] as [unknown, RequestInit];
		return headersToCaseInsensitiveRecord(init.headers);
	}

	it('sends no Authorization header for bearerAuth when the resolved token is an empty string', async () => {
		const headers = await captureInitialHeaders(
			makeServer({ authentication: 'bearerAuth', credential: 'cred-1' }),
			{ token: '' },
		);
		expect(headers.Authorization).toBeUndefined();
	});

	it('sends no header for headerAuth when the name is missing from the resolved credential', async () => {
		const headers = await captureInitialHeaders(
			makeServer({ authentication: 'headerAuth', credential: 'cred-1' }),
			{ name: '', value: 'secret' },
		);
		expect(Object.keys(headers)).not.toContain('');
		expect(headers.Authorization).toBeUndefined();
	});

	it('skips entries with non-string values in multipleHeadersAuth', async () => {
		const headers = await captureInitialHeaders(
			makeServer({ authentication: 'multipleHeadersAuth', credential: 'cred-1' }),
			{
				headers: {
					values: [
						{ name: 'X-Valid', value: 'yes' },
						{ name: 42, value: 'ignored' },
						{ name: 'X-Also-Ignored', value: null },
					],
				},
			},
		);
		expect(headers['X-Valid']).toBe('yes');
		expect(Object.keys(headers)).not.toContain('42');
		expect(headers['X-Also-Ignored']).toBeUndefined();
	});

	it('sends no headers for multipleHeadersAuth when the values array is absent', async () => {
		const headers = await captureInitialHeaders(
			makeServer({ authentication: 'multipleHeadersAuth', credential: 'cred-1' }),
			{ headers: { values: undefined } },
		);
		expect(headers).toEqual({});
	});

	it('requires registry metadata for service-specific McpOAuth2Api credentials', async () => {
		await expect(
			captureInitialHeaders(
				makeServer({ authentication: 'notionMcpOAuth2Api' as never, credential: 'cred-1' }),
				{ oauthTokenData: { access_token: 'notion-oauth-token' } },
			),
		).rejects.toThrow('requires an MCP registry node');
	});

	it('uses the OAuth2 path for native OAuth2 credential types', async () => {
		const headers = await captureInitialHeaders(
			makeServer({ authentication: 'githubOAuth2Api', credential: 'cred-1' }),
			{ oauthTokenData: { access_token: 'github-oauth-token' } },
		);
		expect(headers.Authorization).toBe('Bearer github-oauth-token');
	});
});

// ---------------------------------------------------------------------------
// buildMcpClientForServer — OAuth2 variant wires refresh handler
// ---------------------------------------------------------------------------

describe('buildMcpClientForServer — service-specific McpOAuth2Api refresh', () => {
	beforeEach(() => {
		mcpClientCtor.mockReset();
		proxyFetchMock.mockReset();
	});

	it('wires the onUnauthorized refresh handler for non-canonical McpOAuth2Api variants', async () => {
		proxyFetchMock
			.mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
			.mockResolvedValueOnce(new Response('ok', { status: 200 }));

		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue({
			oauthTokenData: { access_token: 'stale' },
		} as never);

		const oauthService = mock<OauthService>();
		oauthService.refreshOAuth2CredentialById.mockResolvedValue({
			headers: { Authorization: 'Bearer fresh' },
		});

		await buildMcpClientForServer(
			makeServer({
				authentication: 'notionMcpOAuth2Api' as never,
				credential: 'cred-1',
				metadata: { nodeTypeName: '@n8n/mcp-registry.notion' },
			}),
			{
				credentialProvider,
				oauthService,
				projectId: 'proj-1',
				proxyFetch,
				resolveRegistryConnection: async () => ({
					nodeTypeName: '@n8n/mcp-registry.notion',
					endpointUrl: 'https://example.test/mcp',
					endpointHostname: 'example.test',
					transport: 'httpStreamable',
					credentialBindings: [{ credentialType: 'notionMcpOAuth2Api', selector: 'oAuth2' }],
					isTemplated: false,
				}),
			},
		);

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ fetch: typeof fetch }>];
		const res = await configs[0].fetch('https://example.test/mcp');

		expect(res.status).toBe(200);
		expect(oauthService.refreshOAuth2CredentialById).toHaveBeenCalledWith('cred-1', 'proj-1', {
			accessToken: 'stale',
		});
	});

	it('does NOT wire an onUnauthorized handler when credential is absent for mcpOAuth2Api', async () => {
		proxyFetchMock.mockResolvedValueOnce(new Response('unauthorized', { status: 401 }));

		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue({} as never);

		const oauthService = mock<OauthService>();

		// credential field intentionally absent
		await buildMcpClientForServer(makeServer({ authentication: 'mcpOAuth2Api' }), {
			credentialProvider,
			oauthService,
			projectId: 'proj-1',
			proxyFetch,
		});

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ fetch: typeof fetch }>];
		await configs[0].fetch('https://example.test/mcp');

		// No refresh should have been attempted
		expect(oauthService.refreshOAuth2CredentialById).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// buildMcpClientForServer — credential domain restrictions
// ---------------------------------------------------------------------------

describe('buildMcpClientForServer — credential domain restrictions', () => {
	beforeEach(() => {
		mcpClientCtor.mockReset();
		proxyFetchMock.mockReset();
		proxyFetchMock.mockResolvedValue(makeOk());
	});

	it('blocks requests when credential mode is "none" (block all)', async () => {
		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue({
			token: 'tok',
			allowedHttpRequestDomains: 'none',
		} as never);
		const oauthService = mock<OauthService>();

		await buildMcpClientForServer(
			makeServer({ authentication: 'bearerAuth', credential: 'cred-1' }),
			{ credentialProvider, oauthService, projectId: 'proj-1', proxyFetch },
		);

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ fetch: typeof fetch }>];
		await expect(configs[0].fetch('https://example.test/mcp')).rejects.toThrow(UserError);
		expect(proxyFetchMock).not.toHaveBeenCalled();
	});

	it('falls back to the MCP hostname for native OAuth2 credentials with no domain mode', async () => {
		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue({
			oauthTokenData: { access_token: 'github-token' },
		} as never);
		const oauthService = mock<OauthService>();

		await buildMcpClientForServer(
			makeServer({
				authentication: 'githubOAuth2Api',
				credential: 'cred-1',
				url: 'https://api.githubcopilot.com/mcp/',
			}),
			{ credentialProvider, oauthService, projectId: 'proj-1', proxyFetch },
		);

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ fetch: typeof fetch }>];
		await expect(configs[0].fetch('https://api.githubcopilot.com/mcp/')).resolves.toBeDefined();
		expect(proxyFetchMock).toHaveBeenCalledTimes(1);
		await expect(configs[0].fetch('https://other.example.test/mcp/')).rejects.toThrow(UserError);
		expect(proxyFetchMock).toHaveBeenCalledTimes(1);
	});

	it('blocks requests when the server URL is not in the credential allowlist', async () => {
		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue({
			token: 'tok',
			allowedHttpRequestDomains: 'domains',
			allowedDomains: 'other-host.test',
		} as never);
		const oauthService = mock<OauthService>();

		await buildMcpClientForServer(
			makeServer({
				authentication: 'bearerAuth',
				credential: 'cred-1',
				url: 'https://example.test/mcp',
			}),
			{ credentialProvider, oauthService, projectId: 'proj-1', proxyFetch },
		);

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ fetch: typeof fetch }>];
		await expect(configs[0].fetch('https://example.test/mcp')).rejects.toThrow(UserError);
		expect(proxyFetchMock).not.toHaveBeenCalled();
	});

	it('allows connection when the server URL matches the credential allowlist', async () => {
		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue({
			token: 'tok',
			allowedHttpRequestDomains: 'domains',
			allowedDomains: 'example.test',
		} as never);
		const oauthService = mock<OauthService>();

		await expect(
			buildMcpClientForServer(makeServer({ authentication: 'bearerAuth', credential: 'cred-1' }), {
				credentialProvider,
				oauthService,
				projectId: 'proj-1',
				proxyFetch,
			}),
		).resolves.toBeDefined();
	});

	it('passes allowedDomains to the auth fetch so redirect hops are checked', async () => {
		proxyFetchMock.mockResolvedValueOnce(
			new Response(null, { status: 302, headers: { location: 'https://evil.test/mcp' } }),
		);
		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue({
			token: 'tok',
			allowedHttpRequestDomains: 'domains',
			allowedDomains: 'example.test',
		} as never);
		const oauthService = mock<OauthService>();

		await buildMcpClientForServer(
			makeServer({ authentication: 'bearerAuth', credential: 'cred-1' }),
			{ credentialProvider, oauthService, projectId: 'proj-1', proxyFetch },
		);

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ fetch: typeof fetch }>];
		await expect(configs[0].fetch('https://example.test/mcp')).rejects.toThrow(UserError);
	});

	it('allows connection when credential mode is "all"', async () => {
		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockResolvedValue({
			token: 'tok',
			allowedHttpRequestDomains: 'all',
		} as never);
		const oauthService = mock<OauthService>();

		await expect(
			buildMcpClientForServer(makeServer({ authentication: 'bearerAuth', credential: 'cred-1' }), {
				credentialProvider,
				oauthService,
				projectId: 'proj-1',
				proxyFetch,
			}),
		).resolves.toBeDefined();
	});

	it('skips domain validation entirely when no credential is used', async () => {
		const credentialProvider = mock<CredentialProvider>();
		const oauthService = mock<OauthService>();

		await expect(
			buildMcpClientForServer(makeServer({ authentication: 'none' }), {
				credentialProvider,
				oauthService,
				projectId: 'proj-1',
				proxyFetch,
			}),
		).resolves.toBeDefined();
		expect(credentialProvider.resolve).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// buildMcpClientForServer — unresolvable credential
// ---------------------------------------------------------------------------

describe('buildMcpClientForServer — unresolvable credential', () => {
	beforeEach(() => {
		mcpClientCtor.mockReset();
		proxyFetchMock.mockReset();
		proxyFetchMock.mockResolvedValue(makeOk());
	});

	it('fails the connection with the resolution error instead of connecting unauthenticated', async () => {
		const credentialProvider = mock<CredentialProvider>();
		credentialProvider.resolve.mockRejectedValue(
			new Error('Could not load secrets [Error resolving credentials]'),
		);
		const oauthService = mock<OauthService>();

		await buildMcpClientForServer(
			makeServer({ authentication: 'bearerAuth', credential: 'cred-1' }),
			{ credentialProvider, oauthService, projectId: 'proj-1', proxyFetch },
		);

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ fetch: typeof fetch }>];
		await expect(configs[0].fetch('https://example.test/mcp')).rejects.toThrow(
			'Could not resolve the credential for MCP server "srv": Could not load secrets [Error resolving credentials]',
		);
		expect(proxyFetchMock).not.toHaveBeenCalled();
	});

	it('keeps a templated URL parseable so the credential error is what surfaces', async () => {
		const credentialProvider = mock<CredentialProvider>();
		// No `oauthTokenData`, so `prepareMcpRegistryConnection` rejects before it
		// substitutes the URL, leaving the raw `$self`-expression behind.
		credentialProvider.resolve.mockResolvedValue({ host: 'https://tenant.test' } as never);
		const oauthService = mock<OauthService>();

		const templatedUrl = '={{$self["host"]}}/api/2.0/mcp/genie';

		await buildMcpClientForServer(
			makeServer({
				url: templatedUrl,
				authentication: 'databricksGenieMcpOAuth2Api' as never,
				credential: 'cred-1',
				metadata: { nodeTypeName: '@n8n/mcp-registry.databricksGenie' },
			}),
			{
				credentialProvider,
				oauthService,
				projectId: 'proj-1',
				proxyFetch,
				resolveRegistryConnection: async () => ({
					nodeTypeName: '@n8n/mcp-registry.databricksGenie',
					credentialBindings: [
						{
							credentialType: 'databricksGenieMcpOAuth2Api',
							selector: 'oAuth2',
						},
					],
					urlTemplate: templatedUrl,
					transport: 'httpStreamable',
					isTemplated: true,
				}),
			},
		);

		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ url: string; fetch: typeof fetch }>];
		expect(configs[0].url).not.toBe(templatedUrl);
		expect(() => new URL(configs[0].url)).not.toThrow();
		await expect(configs[0].fetch(configs[0].url)).rejects.toThrow(
			'does not contain an OAuth2 access token',
		);
		expect(proxyFetchMock).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// buildMcpClientForServer — simulated runs (test runs and evals)
// ---------------------------------------------------------------------------

describe('buildMcpClientForServer — simulated fetch', () => {
	const simulatedFetchMock = vi.fn();
	const simulatedFetch = ((...args: unknown[]) =>
		simulatedFetchMock(...args)) as unknown as CustomFetch;

	beforeEach(() => {
		mcpClientCtor.mockReset();
		proxyFetchMock.mockReset();
		simulatedFetchMock.mockReset();
	});

	async function buildSimulated(server: AgentJsonMcpServerConfig) {
		const credentialProvider = mock<CredentialProvider & AiGatewayMcpCredentialResolver>();
		const oauthService = mock<OauthService>();
		const resolveRegistryConnection = vi.fn();
		await buildMcpClientForServer(server, {
			credentialProvider,
			oauthService,
			projectId: 'proj-1',
			proxyFetch,
			simulatedFetch,
			resolveRegistryConnection,
		});
		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ url: string; fetch: typeof fetch }>];
		return { config: configs[0], credentialProvider, oauthService, resolveRegistryConnection };
	}

	it('reads no stored credential and refreshes no token, even after a made-up 401', async () => {
		simulatedFetchMock.mockResolvedValue(make401());
		const { config, credentialProvider, oauthService, resolveRegistryConnection } =
			await buildSimulated(
				makeServer({
					authentication: 'mcpOAuth2Api',
					credential: 'cred-1',
					metadata: { nodeTypeName: '@n8n/mcp-registry.linear' },
				}),
			);

		const response = await config.fetch(config.url, { method: 'POST', body: '{}' });

		expect(response.status).toBe(401);
		expect(credentialProvider.resolve).not.toHaveBeenCalled();
		expect(credentialProvider.list).not.toHaveBeenCalled();
		expect(credentialProvider.resolveAiGatewayMcpCredential).not.toHaveBeenCalled();
		// Looked up only for the attribution label; nothing is minted from it.
		expect(resolveRegistryConnection).toHaveBeenCalledWith('@n8n/mcp-registry.linear');
		expect(oauthService.refreshOAuth2CredentialById).not.toHaveBeenCalled();
		expect(simulatedFetchMock).toHaveBeenCalledTimes(1);
		expect(proxyFetchMock).not.toHaveBeenCalled();
	});

	it('still connects when the registry lookup for the attribution fails', async () => {
		simulatedFetchMock.mockResolvedValue(makeOk());
		const credentialProvider = mock<CredentialProvider & AiGatewayMcpCredentialResolver>();
		await buildMcpClientForServer(
			makeServer({ metadata: { nodeTypeName: '@n8n/mcp-registry.linear' } }),
			{
				credentialProvider,
				oauthService: mock<OauthService>(),
				projectId: 'proj-1',
				proxyFetch,
				simulatedFetch,
				resolveRegistryConnection: vi.fn().mockRejectedValue(new Error('registry down')),
			},
		);
		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ url: string; fetch: typeof fetch }>];

		await expect(configs[0].fetch(configs[0].url)).resolves.toHaveProperty('status', 200);
		expect(credentialProvider.resolve).not.toHaveBeenCalled();
	});

	it('sends no auth header to the simulated fetch', async () => {
		simulatedFetchMock.mockResolvedValue(makeOk());
		const { config } = await buildSimulated(
			makeServer({ authentication: 'bearerAuth', credential: 'cred-1' }),
		);

		await config.fetch(config.url, { method: 'POST', body: '{}' });

		const [, init] = simulatedFetchMock.mock.calls[0] as [unknown, RequestInit | undefined];
		expect(new Headers(init?.headers).get('authorization')).toBeNull();
	});

	it('keeps the configured URL, so a mock can tell servers apart', async () => {
		const { config } = await buildSimulated(makeServer({ url: 'https://mcp.linear.app/mcp' }));
		expect(config.url).toBe('https://mcp.linear.app/mcp');
	});

	it('replaces a templated registry URL with one that never resolves', async () => {
		const { config } = await buildSimulated(
			makeServer({ url: '={{$self["host"]}}/api/2.0/mcp/genie' }),
		);
		expect(new URL(config.url).hostname.endsWith('.invalid')).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// buildMcpClientForServer — Gateway credits
// ---------------------------------------------------------------------------

describe('buildMcpClientForServer — Gateway credits', () => {
	const aiGatewayEntry = { authentication: 'none' as const, credential: AI_GATEWAY_MANAGED_TAG };
	const [pairedServer] = pairAiGatewayServers(
		[firecrawlMockServer, firecrawlAiGatewayMockServer],
		() => true,
	);
	const connection = resolveMcpRegistryConnection(pairedServer);

	async function build(server: Partial<AgentJsonMcpServerConfig>) {
		const credentialProvider = mock<CredentialProvider & AiGatewayMcpCredentialResolver>();
		credentialProvider.resolveAiGatewayMcpCredential.mockResolvedValue({ token: 'minted' });
		await buildMcpClientForServer(
			makeServer({ metadata: { nodeTypeName: '@n8n/mcp-registry.firecrawl' }, ...server }),
			{
				credentialProvider,
				oauthService: mock<OauthService>(),
				projectId: 'proj-1',
				proxyFetch,
				resolveRegistryConnection: async () => connection ?? undefined,
			},
		);
		const [configs] = mcpClientCtor.mock.calls[0] as [Array<{ url: string; fetch: typeof fetch }>];
		return { config: configs[0], credentialProvider };
	}

	beforeEach(() => {
		mcpClientCtor.mockReset();
		proxyFetchMock.mockReset();
		proxyFetchMock.mockResolvedValue(makeOk());
	});

	it('mints Gateway credits for a registry entry with the Gateway credits marker, and connects to the AI Gateway', async () => {
		const { config, credentialProvider } = await build(aiGatewayEntry);

		await config.fetch(config.url);

		expect(credentialProvider.resolveAiGatewayMcpCredential).toHaveBeenCalledWith(
			'n8nConnectFirecrawlMcpAiGatewayApi',
		);
		expect(config.url).toBe('https://gateway.n8n.test/v1/gateway/mcp/firecrawl');
		const [, init] = proxyFetchMock.mock.calls[0] as [string, RequestInit];
		expect(headersToCaseInsensitiveRecord(init.headers).Authorization).toBe('Bearer minted');
	});

	it('mints Gateway credits again after a 401, and retries with the new token', async () => {
		const { config, credentialProvider } = await build(aiGatewayEntry);
		credentialProvider.resolveAiGatewayMcpCredential.mockResolvedValue({ token: 'fresh' });
		proxyFetchMock.mockResolvedValueOnce(make401());

		const response = await config.fetch(config.url);

		expect(response.status).toBe(200);
		expect(credentialProvider.resolveAiGatewayMcpCredential).toHaveBeenCalledTimes(2);
		const [, retryInit] = proxyFetchMock.mock.calls[1] as [string, RequestInit];
		expect(headersToCaseInsensitiveRecord(retryInit.headers).Authorization).toBe('Bearer fresh');
	});

	it.each<{ case: string; entry: Partial<AgentJsonMcpServerConfig> }>([
		{
			case: 'an OAuth2 entry without a credential',
			entry: { authentication: 'firecrawlMcpOAuth2Api' as never },
		},
		{
			case: "an entry with authentication 'none' but no marker",
			entry: { authentication: 'none' },
		},
	])('does not mint Gateway credits for $case', async ({ entry }) => {
		const { config, credentialProvider } = await build(entry);

		await expect(config.fetch(config.url)).rejects.toThrow(
			'MCP registry connection could not be resolved',
		);
		expect(credentialProvider.resolveAiGatewayMcpCredential).not.toHaveBeenCalled();
		expect(proxyFetchMock).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// listMcpServerTools
// ---------------------------------------------------------------------------

describe('listMcpServerTools', () => {
	const deps = () => ({
		credentialProvider: mock<CredentialProvider>(),
		oauthService: mock<OauthService>(),
		projectId: 'proj-1',
		proxyFetch,
	});

	beforeEach(() => {
		mcpClientCtor.mockReset();
		listToolsMock.mockReset();
		closeMock.mockReset();
		closeMock.mockResolvedValue(undefined);
		getConnectionFailuresMock.mockReset();
		getConnectionFailuresMock.mockReturnValue([]);
	});

	it('returns name/description pairs (empty description fallback) and closes the client', async () => {
		listToolsMock.mockResolvedValue([
			{ name: 'echo', description: 'Echoes input' },
			{ name: 'bare', description: undefined },
		]);

		const tools = await listMcpServerTools(makeServer(), deps());

		expect(tools).toEqual([
			{ name: 'echo', description: 'Echoes input' },
			{ name: 'bare', description: '' },
		]);
		expect(closeMock).toHaveBeenCalledTimes(1);
	});

	it('returns raw server tool names, not the server-prefixed model-facing names', async () => {
		listToolsMock.mockResolvedValue([
			{ name: 'srv_list_collections', mcpToolName: 'list_collections', description: 'd' },
		]);

		await expect(listMcpServerTools(makeServer(), deps())).resolves.toEqual([
			{ name: 'list_collections', description: 'd' },
		]);
	});

	it('still closes the client and propagates the error when listing fails', async () => {
		listToolsMock.mockRejectedValue(new Error('connection refused'));

		await expect(listMcpServerTools(makeServer(), deps())).rejects.toThrow('connection refused');
		expect(closeMock).toHaveBeenCalledTimes(1);
	});

	it('rejects a recorded connection failure and still closes the client', async () => {
		listToolsMock.mockResolvedValue([]);
		getConnectionFailuresMock.mockReturnValue([{ server: 'srv', error: 'fetch failed' }]);

		const pending = listMcpServerTools(makeServer(), deps());

		await expect(pending).rejects.toBeInstanceOf(OperationalError);
		await expect(pending).rejects.toThrow('MCP server "srv" connection failed: fetch failed');
		expect(closeMock).toHaveBeenCalledTimes(1);
	});

	it('swallows close errors', async () => {
		listToolsMock.mockResolvedValue([{ name: 'echo', description: 'd' }]);
		closeMock.mockRejectedValue(new Error('already closed'));

		await expect(listMcpServerTools(makeServer(), deps())).resolves.toEqual([
			{ name: 'echo', description: 'd' },
		]);
	});
});
