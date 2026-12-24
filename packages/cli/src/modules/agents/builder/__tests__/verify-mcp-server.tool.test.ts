import type { CredentialProvider, McpClient } from '@n8n/agents';
import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';
import type { CustomFetch } from '@n8n/backend-network';
import { mock } from 'vitest-mock-extended';

import type { OauthService } from '@/oauth/oauth.service';

import { buildVerifyMcpServerTool } from '../verify-mcp-server.tool';

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

const buildMcpClientForServerMock = vi.fn<(...args: [unknown, unknown]) => Promise<McpClient>>();

vi.mock('../../json-config/mcp-client-factory', () => ({
	// eslint-disable-next-line @typescript-eslint/promise-function-async
	buildMcpClientForServer: (arg0: unknown, arg1: unknown) =>
		buildMcpClientForServerMock(arg0, arg1),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeDeps(overrides: Partial<Parameters<typeof buildVerifyMcpServerTool>[0]> = {}) {
	return {
		credentialProvider: mock<CredentialProvider>(),
		oauthService: mock<OauthService>(),
		projectId: 'proj-1',
		proxyFetch: vi.fn() as unknown as CustomFetch,
		assertCredentialUsable: vi.fn(async () => {}),
		...overrides,
	};
}

function makeMcpClient(overrides: Partial<McpClient> = {}): McpClient {
	return {
		listTools: vi.fn().mockResolvedValue([]),
		getConnectionFailures: vi.fn().mockReturnValue([]),
		close: vi.fn().mockResolvedValue(undefined),
		...overrides,
	} as unknown as McpClient;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('buildVerifyMcpServerTool', () => {
	beforeEach(() => {
		buildMcpClientForServerMock.mockReset();
	});

	it('accepts a human-readable MCP server name', () => {
		const tool = buildVerifyMcpServerTool(makeDeps());
		const result = (
			tool.inputSchema as unknown as {
				safeParse: (input: unknown) => { success: boolean };
			}
		).safeParse({ name: 'Linear production (EU)', url: 'https://example.test/mcp' });

		expect(result.success).toBe(true);
	});

	it('accepts a native OAuth2 credential type', () => {
		const tool = buildVerifyMcpServerTool(makeDeps());
		const result = (
			tool.inputSchema as unknown as {
				safeParse: (input: unknown) => { success: boolean };
			}
		).safeParse({
			name: 'GitHub',
			url: 'https://api.githubcopilot.com/mcp/',
			authentication: 'githubOAuth2Api',
			credential: 'github-credential',
		});

		expect(result.success).toBe(true);
	});

	it('checks the credential before it connects', async () => {
		const assertCredentialUsable = vi.fn(async () => {
			throw new Error('Credential not found or not accessible');
		});
		const tool = buildVerifyMcpServerTool(makeDeps({ assertCredentialUsable }));

		const result = await tool.handler!(
			{
				name: 'docs',
				url: 'https://example.test/mcp',
				authentication: 'headerAuth',
				credential: 'credential-1',
			},
			{} as never,
		);

		expect(assertCredentialUsable).toHaveBeenCalledWith('credential-1');
		expect(result).toEqual({ ok: false, error: 'Credential not found or not accessible' });
		expect(buildMcpClientForServerMock).not.toHaveBeenCalled();
	});

	it('returns { ok: true, tools } with name and description on success', async () => {
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockResolvedValue([
				{ name: 'echo', description: 'Echo the input' },
				{ name: 'add', description: 'Add two numbers' },
			]),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(makeDeps());
		const result = await tool.handler!(
			{ name: 'my-server', url: 'https://example.test/mcp' },
			{} as never,
		);

		expect(result).toEqual({
			ok: true,
			tools: [
				{ name: 'echo', description: 'Echo the input', category: 'write' },
				{ name: 'add', description: 'Add two numbers', category: 'write' },
			],
		});
	});

	it('classifies tools from their MCP annotations', async () => {
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockResolvedValue([
				{
					name: 'ambiguous_lookup',
					description: 'Inspect data',
					mcpAnnotations: { readOnlyHint: true },
				},
				{
					name: 'search_records',
					description: 'Mutate data',
					mcpAnnotations: { destructiveHint: true },
				},
			]),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const result = await buildVerifyMcpServerTool(makeDeps()).handler!(
			{ name: 'my-server', url: 'https://example.test/mcp' },
			{} as never,
		);

		expect(result).toEqual({
			ok: true,
			tools: [
				{ name: 'ambiguous_lookup', description: 'Inspect data', category: 'read' },
				{ name: 'search_records', description: 'Mutate data', category: 'write' },
			],
		});
	});

	it('returns original unprefixed MCP tool names', async () => {
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockResolvedValue([
				{
					name: 'Linear_Prod_list_issues',
					mcpToolName: 'list_issues',
					description: 'List issues',
				},
			]),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(makeDeps());
		const result = await tool.handler!(
			{ name: 'Linear Prod', url: 'https://example.test/mcp' },
			{} as never,
		);

		expect(result).toEqual({
			ok: true,
			tools: [{ name: 'list_issues', description: 'List issues', category: 'read' }],
		});
	});

	it('rejects toolPermissions keys that match no tool of the server', async () => {
		buildMcpClientForServerMock.mockResolvedValue(
			makeMcpClient({
				listTools: vi
					.fn()
					.mockResolvedValue([
						{ name: 'Linear_Prod_list_issues', mcpToolName: 'list_issues', description: 'd' },
					]),
			}),
		);
		const tool = buildVerifyMcpServerTool(makeDeps());
		const permissions = (tools: Record<string, 'blocked'>) => ({
			categories: { read: 'always_allow' as const, write: 'always_allow' as const },
			tools,
		});

		const rejected = await tool.handler!(
			{
				name: 'Linear Prod',
				url: 'https://example.test/mcp',
				toolPermissions: permissions({ list_isues: 'blocked' }),
			},
			{} as never,
		);
		const accepted = await tool.handler!(
			{
				name: 'Linear Prod',
				url: 'https://example.test/mcp',
				toolPermissions: permissions({ Linear_Prod_list_issues: 'blocked' }),
			},
			{} as never,
		);

		expect(rejected).toMatchObject({ ok: false, error: expect.stringContaining('list_isues') });
		expect(rejected).toMatchObject({
			error: expect.stringContaining('Valid tool names: list_issues'),
		});
		expect(accepted).toMatchObject({ ok: true });
	});

	it('uses an empty string when a tool has no description', async () => {
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockResolvedValue([{ name: 'silent-tool', description: undefined }]),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(makeDeps());
		const result = await tool.handler!(
			{ name: 'my-server', url: 'https://example.test/mcp' },
			{} as never,
		);

		expect(result).toEqual({
			ok: true,
			tools: [{ name: 'silent-tool', description: '', category: 'write' }],
		});
	});

	it('returns { ok: false, error } when the connection fails with no tools', async () => {
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockResolvedValue([]),
			getConnectionFailures: vi
				.fn()
				.mockReturnValue([{ server: 'my-server', error: 'fetch failed' }]),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(makeDeps());
		const result = await tool.handler!(
			{ name: 'my-server', url: 'https://example.test/mcp' },
			{} as never,
		);

		expect(result).toEqual({
			ok: false,
			error: 'MCP server "my-server" connection failed: fetch failed',
		});
	});

	it('does not apply the credential when the connection fails with no tools', async () => {
		const applyCredentialToMcpServer = vi.fn();
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockResolvedValue([]),
			getConnectionFailures: vi
				.fn()
				.mockReturnValue([{ server: 'my-server', error: 'fetch failed' }]),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(
			makeDeps({
				agentId: 'agent-1',
				applyCredentialToMcpServer,
			}),
		);
		const result = await tool.handler!(
			{
				name: 'my-server',
				url: 'https://example.test/mcp',
				credential: 'cred-42',
			},
			{} as never,
		);

		expect(result).toEqual({
			ok: false,
			error: 'MCP server "my-server" connection failed: fetch failed',
		});
		expect(applyCredentialToMcpServer).not.toHaveBeenCalled();
	});

	it('returns { ok: false, error } when listTools throws', async () => {
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockRejectedValue(new Error('connection timeout')),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(makeDeps());
		const result = await tool.handler!(
			{ name: 'my-server', url: 'https://example.test/mcp' },
			{} as never,
		);

		expect(result).toEqual({ ok: false, error: 'connection timeout' });
	});

	it('returns the recorded connection failure instead of a false success', async () => {
		const mcpClient = makeMcpClient({
			getConnectionFailures: vi
				.fn()
				.mockReturnValue([{ server: 'my-server', error: 'authentication failed' }]),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const result = await buildVerifyMcpServerTool(makeDeps()).handler!(
			{ name: 'my-server', url: 'https://example.test/mcp' },
			{} as never,
		);

		expect(result).toEqual({
			ok: false,
			error: 'MCP server "my-server" connection failed: authentication failed',
		});
	});

	it('returns { ok: false, error } with stringified non-Error rejections', async () => {
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockRejectedValue('plain string error'),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(makeDeps());
		const result = await tool.handler!(
			{ name: 'my-server', url: 'https://example.test/mcp' },
			{} as never,
		);

		expect(result).toEqual({ ok: false, error: 'plain string error' });
	});

	it('always closes the client — even when listTools fails', async () => {
		const closeMock = vi.fn().mockResolvedValue(undefined);
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockRejectedValue(new Error('boom')),
			close: closeMock,
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(makeDeps());
		await tool.handler!({ name: 'my-server', url: 'https://example.test/mcp' }, {} as never);

		expect(closeMock).toHaveBeenCalledTimes(1);
	});

	it('closes the client even when close() itself rejects', async () => {
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockResolvedValue([]),
			close: vi.fn().mockRejectedValue(new Error('close error')),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(makeDeps());
		// Should not throw even if close() rejects
		await expect(
			tool.handler!({ name: 'my-server', url: 'https://example.test/mcp' }, {} as never),
		).resolves.toEqual({ ok: true, tools: [] });
	});

	it('forwards connection fields and registry metadata to the factory', async () => {
		const mcpClient = makeMcpClient();
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const deps = makeDeps();
		const tool = buildVerifyMcpServerTool(deps);
		await tool.handler!(
			{
				name: 'my-server',
				url: 'https://example.test/mcp',
				transport: 'sse',
				authentication: 'bearerAuth',
				credential: 'cred-42',
				metadata: { nodeTypeName: '@n8n/mcp-registry.example' },
				connectionTimeoutMs: 42_000,
			},
			{} as never,
		);

		expect(buildMcpClientForServerMock).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'my-server',
				url: 'https://example.test/mcp',
				transport: 'sse',
				authentication: 'bearerAuth',
				credential: 'cred-42',
				metadata: { nodeTypeName: '@n8n/mcp-registry.example' },
				connectionTimeoutMs: 42_000,
			}),
			expect.objectContaining({
				credentialProvider: deps.credentialProvider,
				oauthService: deps.oauthService,
				projectId: deps.projectId,
			}),
		);
	});

	it('defaults connectionTimeoutMs to 10000ms when not provided', async () => {
		const mcpClient = makeMcpClient();
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(makeDeps());
		await tool.handler!({ name: 'my-server', url: 'https://example.test/mcp' }, {} as never);

		expect(buildMcpClientForServerMock).toHaveBeenCalledWith(
			expect.objectContaining({ connectionTimeoutMs: 10_000 }),
			expect.anything(),
		);
	});

	it('times out listTools after the resolved deadline and closes the client', async () => {
		vi.useFakeTimers();
		try {
			const closeMock = vi.fn().mockResolvedValue(undefined);
			const mcpClient = makeMcpClient({
				listTools: vi.fn(async () => await new Promise<never>(() => {})),
				close: closeMock,
			});
			buildMcpClientForServerMock.mockResolvedValue(mcpClient);

			const tool = buildVerifyMcpServerTool(makeDeps());
			const resultPromise = tool.handler!(
				{ name: 'my-server', url: 'https://example.test/mcp' },
				{} as never,
			);

			await vi.advanceTimersByTimeAsync(10_000);
			const result = await resultPromise;

			expect(result).toEqual({
				ok: false,
				error: 'MCP server verification timed out after 10000ms',
			});
			expect(closeMock).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('cancels an in-flight verification when the run is aborted and closes the client', async () => {
		const closeMock = vi.fn().mockResolvedValue(undefined);
		let notifyListToolsStarted: () => void;
		const listToolsStarted = new Promise<void>((resolve) => {
			notifyListToolsStarted = resolve;
		});
		const mcpClient = makeMcpClient({
			listTools: vi.fn(async () => {
				notifyListToolsStarted();
				return await new Promise<never>(() => {});
			}),
			close: closeMock,
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const abortController = new AbortController();
		const tool = buildVerifyMcpServerTool(makeDeps());
		const resultPromise = tool.handler!({ name: 'my-server', url: 'https://example.test/mcp' }, {
			abortSignal: abortController.signal,
		} as never);

		// Wait until listTools has actually started (and the abort listener is
		// registered) before aborting, so this exercises true in-flight
		// cancellation rather than the pre-aborted check.
		await listToolsStarted;
		abortController.abort();
		const result = await resultPromise;

		expect(result).toEqual({ ok: false, error: 'MCP server verification was cancelled' });
		expect(closeMock).toHaveBeenCalledTimes(1);
	});

	it('auto-applies the credential and returns the saved config and hash when the callback reports applied', async () => {
		const savedConfig = {
			name: 'Agent',
			model: 'anthropic/claude-sonnet-4-5',
			instructions: 'Help.',
			mcpServers: [{ name: 'notion', url: 'https://example.test/mcp', credential: 'cred-42' }],
		};
		const applyCredentialToMcpServer = vi
			.fn()
			.mockResolvedValue({ applied: true, config: savedConfig, configHash: 'config-hash' });
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockResolvedValue([{ name: 'echo', description: 'Echo the input' }]),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(
			makeDeps({
				agentId: 'agent-1',
				applyCredentialToMcpServer,
			}),
		);
		const result = await tool.handler!(
			{
				name: 'notion',
				url: 'https://example.test/mcp',
				credential: 'cred-42',
			},
			{} as never,
		);

		expect(applyCredentialToMcpServer).toHaveBeenCalledWith(
			'notion',
			'cred-42',
			expect.objectContaining({ url: 'https://example.test/mcp' }),
		);
		expect(result).toEqual({
			ok: true,
			tools: [{ name: 'echo', description: 'Echo the input', category: 'write' }],
			credentialApplied: true,
			configMutated: true,
			agentId: 'agent-1',
			config: savedConfig,
			configHash: 'config-hash',
		});
	});

	it('returns a plain success result when the callback reports not applied', async () => {
		const applyCredentialToMcpServer = vi.fn().mockResolvedValue({ applied: false });
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockResolvedValue([{ name: 'echo', description: 'Echo the input' }]),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(
			makeDeps({
				agentId: 'agent-1',
				applyCredentialToMcpServer,
			}),
		);
		const result = await tool.handler!(
			{
				name: 'notion',
				url: 'https://example.test/mcp',
				credential: 'cred-42',
			},
			{} as never,
		);

		expect(result).toEqual({
			ok: true,
			tools: [{ name: 'echo', description: 'Echo the input', category: 'write' }],
		});
	});

	it('returns credentialApplied false when the callback throws', async () => {
		const applyCredentialToMcpServer = vi.fn().mockRejectedValue(new Error('config write failed'));
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockResolvedValue([{ name: 'echo', description: 'Echo the input' }]),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(
			makeDeps({
				agentId: 'agent-1',
				applyCredentialToMcpServer,
			}),
		);
		const result = await tool.handler!(
			{
				name: 'notion',
				url: 'https://example.test/mcp',
				credential: 'cred-42',
			},
			{} as never,
		);

		expect(result).toEqual({
			ok: true,
			tools: [{ name: 'echo', description: 'Echo the input', category: 'write' }],
			credentialApplied: false,
		});
	});

	it('does not call the credential callback when verification fails', async () => {
		const applyCredentialToMcpServer = vi.fn();
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockRejectedValue(new Error('connection timeout')),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(
			makeDeps({
				agentId: 'agent-1',
				applyCredentialToMcpServer,
			}),
		);
		await tool.handler!(
			{
				name: 'notion',
				url: 'https://example.test/mcp',
				credential: 'cred-42',
			},
			{} as never,
		);

		expect(applyCredentialToMcpServer).not.toHaveBeenCalled();
	});

	it('does not call the credential callback when no credential is provided', async () => {
		const applyCredentialToMcpServer = vi.fn();
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockResolvedValue([{ name: 'echo', description: 'Echo the input' }]),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(
			makeDeps({
				agentId: 'agent-1',
				applyCredentialToMcpServer,
			}),
		);
		await tool.handler!({ name: 'notion', url: 'https://example.test/mcp' }, {} as never);

		expect(applyCredentialToMcpServer).not.toHaveBeenCalled();
	});

	it.each([
		{ nodeTypeName: '@n8n/mcp-registry.example', shouldApply: true },
		{ nodeTypeName: undefined, shouldApply: false },
	])(
		'saves the Gateway marker only for a verified registry entry ($nodeTypeName)',
		async ({ nodeTypeName, shouldApply }) => {
			const applyCredentialToMcpServer = vi.fn().mockResolvedValue({
				applied: true,
				config: {},
				configHash: 'config-hash',
			});
			buildMcpClientForServerMock.mockResolvedValue(makeMcpClient());
			const tool = buildVerifyMcpServerTool(
				makeDeps({ agentId: 'agent-1', applyCredentialToMcpServer }),
			);
			const input = {
				name: 'docs',
				url: 'https://example.test/mcp',
				transport: 'sse',
				authentication: 'none',
				credential: AI_GATEWAY_MANAGED_TAG,
				metadata: { nodeTypeName },
			};

			const result = await tool.handler!(input, {} as never);

			if (shouldApply) {
				expect(result).toMatchObject({ ok: true, credentialApplied: true });
				expect(applyCredentialToMcpServer).toHaveBeenCalledWith('docs', AI_GATEWAY_MANAGED_TAG, {
					url: input.url,
					transport: 'sse',
					authentication: 'none',
					nodeTypeName,
				});
			} else {
				expect(result).toEqual({ ok: true, tools: [] });
				expect(applyCredentialToMcpServer).not.toHaveBeenCalled();
			}
		},
	);

	it('does not call the credential callback when authentication is none', async () => {
		const applyCredentialToMcpServer = vi.fn();
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockResolvedValue([{ name: 'echo', description: 'Echo the input' }]),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(
			makeDeps({
				agentId: 'agent-1',
				applyCredentialToMcpServer,
			}),
		);
		const result = await tool.handler!(
			{
				name: 'notion',
				url: 'https://example.test/mcp',
				authentication: 'none',
				credential: 'cred-42',
			},
			{} as never,
		);

		expect(applyCredentialToMcpServer).not.toHaveBeenCalled();
		expect(result).toEqual({
			ok: true,
			tools: [{ name: 'echo', description: 'Echo the input', category: 'write' }],
		});
	});

	it('passes the full verified endpoint to the credential callback', async () => {
		const applyCredentialToMcpServer = vi.fn().mockResolvedValue({ applied: false });
		const mcpClient = makeMcpClient({
			listTools: vi.fn().mockResolvedValue([{ name: 'echo', description: 'Echo the input' }]),
		});
		buildMcpClientForServerMock.mockResolvedValue(mcpClient);

		const tool = buildVerifyMcpServerTool(
			makeDeps({
				agentId: 'agent-1',
				applyCredentialToMcpServer,
			}),
		);
		await tool.handler!(
			{
				name: 'notion',
				url: 'https://example.test/mcp',
				transport: 'sse',
				authentication: 'bearerAuth',
				credential: 'cred-42',
				metadata: { nodeTypeName: 'registry.node' },
			},
			{} as never,
		);

		expect(applyCredentialToMcpServer).toHaveBeenCalledWith('notion', 'cred-42', {
			url: 'https://example.test/mcp',
			transport: 'sse',
			authentication: 'bearerAuth',
			nodeTypeName: 'registry.node',
		});
	});
});

describe('agent_builder_verify_mcp_server model output', () => {
	function modelView(result: Record<string, unknown>) {
		return buildVerifyMcpServerTool(makeDeps()).toModelOutput!(result) as Record<string, unknown>;
	}

	it('tells the model that an applied credential needs no patch', () => {
		const view = modelView({ ok: true, tools: [], credentialApplied: true, configHash: 'h' });

		expect(view.nextStep).toContain('Do not patch');
		expect(view.nextStep).toContain('baseConfigHash');
	});

	it('adds no next step to a plain verification', () => {
		expect(modelView({ ok: true, tools: [] })).not.toHaveProperty('nextStep');
		expect(modelView({ ok: false, error: 'down' })).not.toHaveProperty('nextStep');
	});
});
