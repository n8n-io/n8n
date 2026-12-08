import type { BuiltTool, McpClient, McpConnectionFailedEvent } from '@n8n/agents';
import { AI_GATEWAY_MANAGED_TAG, type McpServerConnector } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import type { CredentialsFinderService } from '@n8n/backend-services';
import type { CredentialsEntity, CredentialsRepository, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { CredentialsService } from '@/credentials/credentials.service';
import { buildMcpClientForServer } from '@/modules/agents/json-config/mcp-client-factory';
import { createAiMcpFetch } from '@/utils/ai-proxy-fetch';
import type { McpRegistryService } from '@/modules/mcp-registry/registry/mcp-registry.service';
import type { OauthService } from '@/oauth/oauth.service';
import type { McpRegistryConnection } from 'n8n-workflow';

import { ConnectorToolAdapter } from '../connector-tool.adapter';

vi.mock('@/modules/agents/json-config/mcp-client-factory', () => ({
	buildMcpClientForServer: vi.fn(),
}));
vi.mock('@/modules/agents/adapters/agents-credential-provider', () => ({
	AgentsCredentialProvider: vi.fn(),
}));
vi.mock('@/credentials/credentials.service', () => ({ CredentialsService: class {} }));
vi.mock('@/utils/ai-proxy-fetch', () => ({ createAiMcpFetch: vi.fn() }));
const limitAiResponseBody = vi.hoisted(() => vi.fn((response: Response) => response));
vi.mock('@n8n/ai-utilities', () => ({ limitAiResponseBody }));

const PROJECT_ID = 'project-1';
const USER = mock<User>({ id: 'user-1' });
const build = vi.mocked(buildMcpClientForServer);

beforeAll(() => {
	Container.set(CredentialsService, mock<CredentialsService>());
});

function notion(overrides: Partial<McpServerConnector> = {}): McpServerConnector {
	return {
		name: 'notion',
		url: 'https://mcp.notion.com/mcp',
		transport: 'streamableHttp',
		authentication: 'notionMcpOAuth2Api',
		credential: 'cred-1',
		metadata: { nodeTypeName: '@n8n/mcp-registry.notion' },
		toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
		...overrides,
	};
}

function builtTool(name: string, handler = vi.fn()): BuiltTool {
	return {
		name: `notion_${name}`,
		mcpToolName: name,
		description: `Tool ${name}`,
		inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
		handler,
		mcpTool: true,
		mcpServerName: 'notion',
		mcpAnnotations: { readOnlyHint: true },
	} as BuiltTool;
}

function fakeClient(
	tools: BuiltTool[],
	failures: McpConnectionFailedEvent[] = [],
	instructions: Record<string, string> = {},
) {
	const client = mock<McpClient>();
	client.listTools.mockResolvedValue(tools);
	client.getConnectionFailures.mockReturnValue(failures);
	client.getServerInstructions.mockReturnValue(instructions);
	client.close.mockResolvedValue();
	return client;
}

function setup() {
	const credentialsFinder = mock<CredentialsFinderService>();
	const credentialsRepository = mock<CredentialsRepository>();
	const registry = mock<McpRegistryService>();
	const adapter = new ConnectorToolAdapter(
		mock<Logger>(),
		credentialsFinder,
		credentialsRepository,
		registry,
		mock<OauthService>(),
		mock<OutboundHttp>(),
	);
	return { adapter, credentialsFinder, credentialsRepository, registry };
}

let adapters: ConnectorToolAdapter[] = [];

function track<T extends { adapter: ConnectorToolAdapter }>(value: T): T {
	adapters.push(value.adapter);
	return value;
}

afterEach(async () => {
	await Promise.all(adapters.map(async (adapter) => await adapter.closeAll()));
	adapters = [];
	vi.clearAllMocks();
});

describe('ConnectorToolAdapter', () => {
	it('reuses one connection for the calls of a connector', async () => {
		const handler = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '2 pages' }] });
		build.mockResolvedValue(fakeClient([builtTool('notion-search', handler)]));
		const { adapter } = track(setup());

		await adapter.callTool('row-1:a', PROJECT_ID, notion(), 'notion-search', { query: 'plans' });
		const result = await adapter.callTool('row-1:a', PROJECT_ID, notion(), 'notion-search', {
			query: 'roadmap',
		});

		expect(build).toHaveBeenCalledTimes(1);
		expect(handler).toHaveBeenLastCalledWith({ query: 'roadmap' }, { toolName: 'notion-search' });
		expect(result).toEqual({
			status: 'success',
			result: { content: [{ type: 'text', text: '2 pages' }] },
		});
	});

	it('opens the connector as an MCP server of an agent, with its permissions and no approvals', async () => {
		build.mockResolvedValue(fakeClient([]));
		const { adapter } = track(setup());

		await adapter.callTool('row-1:a', PROJECT_ID, notion(), 'notion-search', {});

		expect(build).toHaveBeenCalledWith(
			{
				name: 'notion',
				url: 'https://mcp.notion.com/mcp',
				transport: 'streamableHttp',
				authentication: 'notionMcpOAuth2Api',
				credential: 'cred-1',
				metadata: { nodeTypeName: '@n8n/mcp-registry.notion' },
				toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
			},
			expect.objectContaining({ projectId: PROJECT_ID, nonInterrupting: true }),
		);
	});

	it('limits the size of each response of the MCP server', async () => {
		const response = new Response('{}');
		vi.mocked(createAiMcpFetch).mockReturnValue(vi.fn().mockResolvedValue(response));
		build.mockResolvedValue(fakeClient([]));
		const { adapter } = track(setup());
		await adapter.callTool('row-1:a', PROJECT_ID, notion(), 'notion-search', {});
		const [, deps] = build.mock.calls[0];

		await deps.proxyFetch?.('https://mcp.notion.com/mcp');

		expect(limitAiResponseBody).toHaveBeenCalledWith(response);
	});

	it('opens a new connection for a new key, so a changed connector does not keep old settings', async () => {
		build.mockResolvedValueOnce(fakeClient([])).mockResolvedValueOnce(fakeClient([]));
		const { adapter } = track(setup());

		await adapter.callTool('row-1:a', PROJECT_ID, notion(), 'notion-search', {});
		await adapter.callTool('row-1:b', PROJECT_ID, notion(), 'notion-search', {});

		expect(build).toHaveBeenCalledTimes(2);
	});

	it('does not run a tool that the permissions leave out of the list', async () => {
		const handler = vi.fn();
		build.mockResolvedValue(fakeClient([builtTool('notion-search', handler)]));
		const { adapter } = track(setup());

		const result = await adapter.callTool(
			'row-1:a',
			PROJECT_ID,
			notion(),
			'notion-delete-pages',
			{},
		);

		expect(result).toEqual({ status: 'unknown_tool' });
		expect(handler).not.toHaveBeenCalled();
	});

	it('reports a connection that fails, closes it, and connects again on the next call', async () => {
		const failed = fakeClient([], [mock<McpConnectionFailedEvent>({ error: '401 Unauthorized' })]);
		const handler = vi.fn().mockResolvedValue({ content: [] });
		build
			.mockResolvedValueOnce(failed)
			.mockResolvedValueOnce(fakeClient([builtTool('notion-search', handler)]));
		const { adapter } = track(setup());

		await expect(
			adapter.callTool('row-1:a', PROJECT_ID, notion(), 'notion-search', {}),
		).resolves.toEqual({ status: 'disconnected', message: '401 Unauthorized' });
		expect(failed.close).toHaveBeenCalled();
		await expect(
			adapter.callTool('row-1:a', PROJECT_ID, notion(), 'notion-search', {}),
		).resolves.toMatchObject({ status: 'success' });
		expect(build).toHaveBeenCalledTimes(2);
	});

	it('returns the error of a tool that fails', async () => {
		const handler = vi.fn().mockRejectedValue(new Error('The tool call timed out'));
		build.mockResolvedValue(fakeClient([builtTool('notion-search', handler)]));
		const { adapter } = track(setup());

		await expect(
			adapter.callTool('row-1:a', PROJECT_ID, notion(), 'notion-search', {}),
		).resolves.toEqual({ status: 'error', message: 'The tool call timed out' });
	});

	describe('discover', () => {
		it('lists every tool with its schema, annotations, and category, and the instructions of the server', async () => {
			const client = fakeClient(
				[
					builtTool('notion-search'),
					{ ...builtTool('notion-delete-pages'), mcpAnnotations: undefined } as BuiltTool,
				],
				[],
				{ notion: 'Search before you create a page.' },
			);
			build.mockResolvedValue(client);
			const { adapter, credentialsFinder, credentialsRepository, registry } = track(setup());
			registry.getConnection.mockResolvedValue(mock<McpRegistryConnection>());
			credentialsFinder.findCredentialForUser.mockResolvedValue(
				mock<CredentialsEntity>({ id: 'cred-1' }),
			);
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
				{ id: 'cred-1', name: 'Notion account', type: 'notionMcpOAuth2Api' },
			]);
			credentialsRepository.hasResolvableCredential.mockResolvedValue(false);
			const { name: _name, toolPermissions: _permissions, ...connection } = notion();

			const result = await adapter.discover(USER, PROJECT_ID, connection);

			const inputSchema = { type: 'object', properties: { query: { type: 'string' } } };
			expect(result).toEqual({
				status: 'connected',
				tools: [
					{
						name: 'notion-search',
						description: 'Tool notion-search',
						inputSchema,
						annotations: { readOnlyHint: true },
						category: 'read',
					},
					{
						name: 'notion-delete-pages',
						description: 'Tool notion-delete-pages',
						inputSchema,
						category: 'write',
					},
				],
				instructions: 'Search before you create a page.',
			});
			expect(build).toHaveBeenCalledWith(
				expect.objectContaining({
					toolPermissions: { categories: { read: 'always_allow', write: 'always_allow' } },
				}),
				expect.anything(),
			);
			expect(client.close).toHaveBeenCalled();
		});

		it('does not connect with a credential that the person cannot use', async () => {
			const { adapter, credentialsFinder, registry } = track(setup());
			registry.getConnection.mockResolvedValue(mock<McpRegistryConnection>());
			credentialsFinder.findCredentialForUser.mockResolvedValue(null);
			const { name: _name, toolPermissions: _permissions, ...connection } = notion();

			await expect(adapter.discover(USER, PROJECT_ID, connection)).resolves.toEqual({
				status: 'disconnected',
				message: 'The credential is missing, or you cannot use it.',
			});
			expect(build).not.toHaveBeenCalled();
		});
	});

	describe('check', () => {
		it('refuses a credential that the person cannot use', async () => {
			const { adapter, credentialsFinder, registry } = track(setup());
			registry.getConnection.mockResolvedValue(mock<McpRegistryConnection>());
			credentialsFinder.findCredentialForUser.mockResolvedValue(null);

			await expect(adapter.check(USER, PROJECT_ID, notion())).resolves.toEqual({
				ok: false,
				message: 'The credential is missing, or you cannot use it.',
			});
		});

		it('accepts a credential that the person can use and the project can use', async () => {
			const { adapter, credentialsFinder, credentialsRepository, registry } = track(setup());
			registry.getConnection.mockResolvedValue(mock<McpRegistryConnection>());
			credentialsFinder.findCredentialForUser.mockResolvedValue(
				mock<CredentialsEntity>({ id: 'cred-1' }),
			);
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
				{ id: 'cred-1', name: 'Notion account', type: 'notionMcpOAuth2Api' },
			]);
			credentialsRepository.hasResolvableCredential.mockResolvedValue(false);

			await expect(adapter.check(USER, PROJECT_ID, notion())).resolves.toEqual({ ok: true });
		});
	});

	describe('credentialName', () => {
		it('names a credential that the project can use', async () => {
			const { adapter, credentialsRepository } = track(setup());
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
				{ id: 'cred-1', name: 'Notion account', type: 'notionMcpOAuth2Api' },
			]);

			await expect(adapter.credentialName(PROJECT_ID, notion())).resolves.toBe('Notion account');
			expect(credentialsRepository.findCredentialsUsableInProject).toHaveBeenCalledWith(
				PROJECT_ID,
				['cred-1'],
			);
		});

		it('names no credential that the project cannot use, and none for Gateway credits', async () => {
			const { adapter, credentialsRepository } = track(setup());
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([]);

			await expect(adapter.credentialName(PROJECT_ID, notion())).resolves.toBeNull();
			await expect(
				adapter.credentialName(PROJECT_ID, notion({ credential: AI_GATEWAY_MANAGED_TAG })),
			).resolves.toBeNull();
		});
	});

	describe('unavailableReason', () => {
		it('reports a credential that resolves per person, because calls run without a person', async () => {
			const { adapter, credentialsRepository } = track(setup());
			credentialsRepository.findCredentialsUsableInProject.mockResolvedValue([
				{ id: 'cred-1', name: 'Notion account', type: 'notionMcpOAuth2Api' },
			]);
			credentialsRepository.hasResolvableCredential.mockResolvedValue(true);

			await expect(adapter.unavailableReason(PROJECT_ID, notion())).resolves.toBe(
				'credential_unavailable',
			);
		});

		it('needs no stored credential for Gateway credits', async () => {
			const { adapter, credentialsRepository } = track(setup());

			await expect(
				adapter.unavailableReason(PROJECT_ID, notion({ credential: AI_GATEWAY_MANAGED_TAG })),
			).resolves.toBeNull();
			expect(credentialsRepository.findCredentialsUsableInProject).not.toHaveBeenCalled();
		});
	});
});
