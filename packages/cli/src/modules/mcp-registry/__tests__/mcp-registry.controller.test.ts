import type { McpRegistryDiscoveryResponse } from '@n8n/api-types';
import type { AuthenticatedRequest, User } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { BadRequestError, ServiceUnavailableError } from '@n8n/errors';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import type { SystemTaskRunner } from '@/scheduling/system-tasks/system-task-runner';
import type { GatewayActionsFlagGate } from '@/services/gateway-actions-flag-gate';

import type { McpConnectionDiscoveryService } from '../mcp-connection-discovery.service';
import { McpRegistryController } from '../mcp-registry.controller';
import { pairAiGatewayServers } from '../registry/mcp-registry-ai-gateway';
import type { McpRegistryService } from '../registry/mcp-registry.service';
import {
	braveSearchAiGatewayMockServer,
	databricksGenieTemplatedMockServer,
	firecrawlAiGatewayMockServer,
	firecrawlMockServer,
	linearMockServer,
	notionMockServer,
	readWebPageAiGatewayActionMockServer,
} from '../registry/mock-servers';

describe('McpRegistryController', () => {
	const service = mock<McpRegistryService>();
	const discoveryService = mock<McpConnectionDiscoveryService>();
	const gate = mock<GatewayActionsFlagGate>();
	const systemTaskRunner = mock<SystemTaskRunner>();
	const req = mock<AuthenticatedRequest>({ user: mock<User>() });
	const controller = new McpRegistryController(service, discoveryService, gate, systemTaskRunner);
	const routes = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		McpRegistryController as never,
	).routes;

	beforeEach(() => {
		vi.clearAllMocks();
		gate.isEnabled.mockResolvedValue(false);
	});

	it.each(['listServers', 'discover'])(
		'%s requires the existing MCP OAuth scope',
		(handlerName) => {
			expect(routes.get(handlerName)?.accessScope).toEqual({
				scope: 'mcp:oauth',
				globalOnly: true,
			});
		},
	);

	it('refresh requires the global MCP manage scope', () => {
		expect(routes.get('refresh')?.accessScope).toEqual({
			scope: 'mcp:manage',
			globalOnly: true,
		});
	});

	it('gates every route with an explicit global access scope', () => {
		for (const [, route] of routes.entries()) {
			expect(route.accessScope).toBeDefined();
			expect(route.accessScope?.globalOnly).toBe(true);
		}
	});

	describe('listServers', () => {
		it('returns active servers projected to the public response shape', async () => {
			service.getDiscoverable.mockResolvedValue([notionMockServer, linearMockServer]);

			const result = await controller.listServers(req);

			expect(gate.isEnabled).toHaveBeenCalledWith(req.user);
			expect(service.getDiscoverable).toHaveBeenCalledWith({ includeGatewayActions: false });
			expect(result).toHaveLength(2);

			const notion = result.find((s) => s.slug === 'notion');
			expect(notion).toMatchObject({
				slug: 'notion',
				name: 'com.notion/mcp',
				title: 'Notion',
				credentials: [{ credentialType: 'notionMcpOAuth2Api', name: 'OAuth2', value: 'oAuth2' }],
				isOfficial: true,
				status: 'active',
			});
			// Internal transport URLs must not leak.
			expect(notion).not.toHaveProperty('remotes');
			expect(notion).not.toHaveProperty('origin');
		});

		it('lists Gateway credits on a paired server, hides its AI Gateway row, and keeps a gateway-only row', async () => {
			service.getDiscoverable.mockResolvedValue(
				pairAiGatewayServers(
					[firecrawlMockServer, firecrawlAiGatewayMockServer, braveSearchAiGatewayMockServer],
					() => true,
				),
			);

			const result = await controller.listServers(req);

			expect(result.map(({ slug, credentials }) => ({ slug, credentials }))).toEqual([
				{
					slug: 'firecrawl',
					credentials: [
						{ credentialType: 'firecrawlMcpOAuth2Api', name: 'OAuth2', value: 'oAuth2' },
						{
							credentialType: 'n8nConnectFirecrawlMcpAiGatewayApi',
							name: 'Gateway credits',
							value: 'aiGateway',
						},
					],
				},
				{
					slug: 'n8n-connect-brave-search',
					credentials: [
						{
							credentialType: 'n8nConnectBraveSearchMcpAiGatewayApi',
							name: 'Gateway credits',
							value: 'aiGateway',
						},
					],
				},
			]);
		});

		it('requests actions for the variant user', async () => {
			gate.isEnabled.mockResolvedValue(true);
			service.getDiscoverable.mockResolvedValue([readWebPageAiGatewayActionMockServer]);

			expect(await controller.listServers(req)).toMatchObject([{ aiGatewayKind: 'action' }]);
			expect(service.getDiscoverable).toHaveBeenCalledWith({ includeGatewayActions: true });
		});

		it('marks a server whose URL is a template', async () => {
			service.getDiscoverable.mockResolvedValue([
				notionMockServer,
				databricksGenieTemplatedMockServer,
			]);

			const result = await controller.listServers(req);

			expect(result.map((s) => s.slug)).toEqual(['notion', 'databricks-genie']);
			expect(result.find((server) => server.slug === 'notion')?.isTemplated).toBe(false);
			expect(result.find((server) => server.slug === 'databricks-genie')?.isTemplated).toBe(true);
		});

		it('returns an empty array when the registry has no servers', async () => {
			service.getDiscoverable.mockResolvedValue([]);

			const result = await controller.listServers(req);

			expect(result).toEqual([]);
		});
	});

	describe('discover', () => {
		it('validates and delegates a discovery request for the authenticated user', async () => {
			const user = mock<User>();
			const response: McpRegistryDiscoveryResponse = {
				status: 'connected',
				connection: {
					url: 'https://mcp.example.com',
					transport: 'streamableHttp',
					authentication: 'githubMcpOAuth2Api',
					credentialId: 'credential-1',
				},
				tools: [{ name: 'list_repositories', category: 'read' }],
			};
			discoveryService.discover.mockResolvedValue(response);

			await expect(
				controller.discover(
					mock<AuthenticatedRequest>({
						user,
						body: { slug: ' github ', credentialId: ' cred-1 ' },
					}),
				),
			).resolves.toEqual(response);
			expect(discoveryService.discover).toHaveBeenCalledWith(user, {
				slug: 'github',
				credentialId: 'cred-1',
			});
		});

		it.each([
			{},
			{ slug: '', credentialId: 'credential-1' },
			{ slug: 'github', credentialId: '' },
			{ slug: 'github', credentialId: 'credential-1', extra: true },
		])('rejects an invalid discovery request without connecting: %o', async (body) => {
			await expect(
				controller.discover(mock<AuthenticatedRequest>({ body })),
			).rejects.toBeInstanceOf(BadRequestError);
			expect(discoveryService.discover).not.toHaveBeenCalled();
		});
	});

	describe('refresh', () => {
		it.each(['enqueued', 'already_queued'] as const)(
			'returns 202 with status %s when the refresh task is accepted',
			async (status) => {
				const res = mock<Response>();
				systemTaskRunner.enqueueOneOff.mockResolvedValue(status);

				await expect(controller.refresh(mock<AuthenticatedRequest>(), res)).resolves.toEqual({
					status,
				});

				expect(systemTaskRunner.enqueueOneOff).toHaveBeenCalledExactlyOnceWith(
					'mcp-registry-refresh',
				);
				expect(res.status).toHaveBeenCalledExactlyOnceWith(202);
			},
		);

		it.each(['not_found', 'unavailable'] as const)(
			'throws ServiceUnavailableError when the refresh task returns %s',
			async (result) => {
				const res = mock<Response>();
				systemTaskRunner.enqueueOneOff.mockResolvedValue(result);

				await expect(controller.refresh(mock<AuthenticatedRequest>(), res)).rejects.toBeInstanceOf(
					ServiceUnavailableError,
				);
				expect(res.status).not.toHaveBeenCalled();
			},
		);
	});
});
