import type { EventService, ProjectScopeService } from '@n8n/backend-services';
import type { OperationContext, TransactionRunner } from '@n8n/db';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { McpServer } from '../database/entities/mcp-server.entity';
import type { McpServerBlockRepository } from '../database/repositories/mcp-server-block.repository';
import type { McpServerConnectionRepository } from '../database/repositories/mcp-server-connection.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import type { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { McpServerUrlReservedError } from '../errors/mcp-server-url-reserved.error';
import { McpServerUrlTakenError } from '../errors/mcp-server-url-taken.error';
import type { RefreshTokenPort } from '../ports/refresh-token.port';
import type { McpServerProtectedResource } from '../services/mcp-server-protected-resource.service';
import { McpServersService } from '../services/mcp-servers.service';

const PROJECT_ID = 'project-1';
const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';
const ACTOR = { userId: 'user-1', source: 'ui' as const };
const NOW = new Date('2026-12-04T12:00:00.000Z');

function serverRow(overrides: Partial<McpServer> = {}): McpServer {
	return mock<McpServer>({
		id: SERVER_ID,
		projectId: PROJECT_ID,
		name: 'Sales tools',
		slug: 'sales-tools',
		description: 'Old description',
		createdById: 'user-1',
		createdAt: new Date('2026-12-04T11:00:00.000Z'),
		updatedAt: NOW,
		deletedAt: null,
		...overrides,
	});
}

function setup() {
	const servers = mock<McpServerRepository>();
	const tools = mock<McpServerToolRepository>();
	const connections = mock<McpServerConnectionRepository>();
	const blocks = mock<McpServerBlockRepository>();
	const projectScopeService = mock<ProjectScopeService>();
	const events = mock<EventService>();
	const resources = mock<McpServerProtectedResource>();
	const refreshTokens = mock<RefreshTokenPort>();
	const txRunner = mock<TransactionRunner>();

	txRunner.run.mockImplementation(
		async <T>(ctx: OperationContext, fn: (ctx: OperationContext) => Promise<T>) => await fn(ctx),
	);
	resources.serverUrl.mockImplementation(({ slug }) => `https://n8n.test/mcp-servers/${slug}`);
	servers.withProjects.mockImplementation(async (rows) =>
		rows.map((server) => ({ server, project: { name: 'Marketing', type: 'team' as const } })),
	);
	connections.listByServer.mockResolvedValue([]);
	blocks.listByServer.mockResolvedValue([]);

	const service = new McpServersService(
		servers,
		tools,
		connections,
		blocks,
		projectScopeService,
		events,
		resources,
		refreshTokens,
		txRunner,
	);
	return {
		service,
		servers,
		tools,
		connections,
		blocks,
		events,
		refreshTokens,
		projectScopeService,
	};
}

describe('McpServersService.list', () => {
	const connector = (name: string, metadata?: Record<string, string>) => ({
		name,
		url: 'https://mcp.notion.com/mcp',
		transport: 'streamableHttp',
		authentication: 'none',
		...(metadata && { metadata }),
		toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
	});

	it('lists the apps of the connectors once each, and none without read access', async () => {
		const { service, servers, tools, connections, projectScopeService } = setup();
		servers.projectExists.mockResolvedValue(true);
		servers.listInProjects.mockResolvedValue([serverRow()]);
		tools.countByServers.mockResolvedValue(new Map([[SERVER_ID, 3]]));
		connections.countActiveByServers.mockResolvedValue(new Map());
		tools.listConnectorsOfServers.mockResolvedValue([
			{
				serverId: SERVER_ID,
				toolName: 'notion',
				toolData: { connector: connector('notion', { nodeTypeName: '@n8n/mcp-registry.notion' }) },
			},
			{
				serverId: SERVER_ID,
				toolName: 'notion_2',
				toolData: {
					connector: connector('notion_2', {
						nodeTypeName: '@n8n/mcp-registry.notion',
						title: 'Team Notion',
					}),
				},
			},
			{
				serverId: SERVER_ID,
				toolName: 'wiki',
				toolData: { connector: connector('wiki', { title: 'Team wiki' }) },
			},
		]);
		projectScopeService.hasScopes.mockResolvedValue(true);

		const [item] = await service.list(PROJECT_ID, mock());

		expect(item.connectorApps).toEqual([
			{ nodeTypeName: '@n8n/mcp-registry.notion', title: 'notion' },
			{ title: 'Team wiki' },
		]);

		projectScopeService.hasScopes.mockResolvedValue(false);
		const [hidden] = await service.list(PROJECT_ID, mock());
		expect(hidden.connectorApps).toBeNull();
	});
});

describe('McpServersService telemetry', () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: NOW });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('emits mcp-server-updated when name and/or description changes without a slug change', async () => {
		const { service, servers, events } = setup();
		const updated = serverRow({ name: 'Renamed', description: 'New desc' });
		servers.update.mockResolvedValue(updated);

		await service.update(
			PROJECT_ID,
			SERVER_ID,
			{ name: 'Renamed', description: 'New desc' },
			ACTOR,
		);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-updated', {
			...ACTOR,
			serverId: SERVER_ID,
			fields: ['name', 'description'],
		});
	});

	it('emits both mcp-server-url-changed and mcp-server-updated when one save changes URL and name', async () => {
		const { service, servers, events } = setup();
		const current = serverRow({ slug: 'sales-tools' });
		const updated = serverRow({ name: 'Revenue tools', slug: 'revenue-tools' });
		servers.findInProjectForUpdate.mockResolvedValue(current);
		servers.changeSlug.mockResolvedValue(updated);

		await service.update(
			PROJECT_ID,
			SERVER_ID,
			{ name: 'Revenue tools', slug: 'revenue-tools' },
			ACTOR,
		);

		expect(events.emit).toHaveBeenCalledWith('mcp-server-url-changed', {
			...ACTOR,
			serverId: SERVER_ID,
			connectionCount: 0,
		});
		expect(events.emit).toHaveBeenCalledWith('mcp-server-updated', {
			...ACTOR,
			serverId: SERVER_ID,
			fields: ['name'],
		});
	});

	it('emits only mcp-server-url-changed when only the slug changes', async () => {
		const { service, servers, events } = setup();
		servers.findInProjectForUpdate.mockResolvedValue(serverRow({ slug: 'sales-tools' }));
		servers.changeSlug.mockResolvedValue(serverRow({ slug: 'new-slug' }));

		await service.update(PROJECT_ID, SERVER_ID, { slug: 'new-slug' }, ACTOR);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-url-changed', {
			...ACTOR,
			serverId: SERVER_ID,
			connectionCount: 0,
		});
	});

	it('emits mcp-server-deleted with serverAgeSeconds and toolCount', async () => {
		const { service, servers, tools, events } = setup();
		servers.findInProject.mockResolvedValue(
			serverRow({ createdAt: new Date('2026-12-04T11:30:00.000Z') }),
		);
		servers.softDelete.mockResolvedValue(true);
		tools.countByServers.mockResolvedValue(new Map([[SERVER_ID, 5]]));

		await service.delete(PROJECT_ID, SERVER_ID, ACTOR);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-deleted', {
			...ACTOR,
			serverId: SERVER_ID,
			projectId: PROJECT_ID,
			serverAgeSeconds: 1800,
			toolCount: 5,
		});
	});

	it('emits only mcp-server-created on successful create (no failure event)', async () => {
		const { service, servers, events } = setup();
		servers.projectExists.mockResolvedValue(true);
		servers.create.mockResolvedValue(serverRow());

		await service.create(
			PROJECT_ID,
			{ name: 'Sales tools', slug: 'sales-tools', description: 'Old description' },
			ACTOR,
		);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-created', {
			...ACTOR,
			serverId: SERVER_ID,
			projectId: PROJECT_ID,
		});
	});

	describe('builder action failure events', () => {
		it('emits create_server failure without serverId and rethrows the exact error', async () => {
			const { service, servers, events } = setup();
			const urlTaken = new McpServerUrlTakenError();
			servers.projectExists.mockResolvedValue(true);
			servers.create.mockRejectedValue(urlTaken);
			const assistantActor = { userId: 'user-1', source: 'assistant' as const, threadId: 't-1' };

			await expect(
				service.create(
					PROJECT_ID,
					{ name: 'Sales', slug: 'sales-tools', description: '' },
					assistantActor,
				),
			).rejects.toBe(urlTaken);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...assistantActor,
				action: 'create_server',
				errorReason: 'conflict',
				errorName: 'McpServerUrlTakenError',
			});
		});

		it('emits create_server not_found when the project does not exist', async () => {
			const { service, servers, events } = setup();
			servers.projectExists.mockResolvedValue(false);

			await expect(
				service.create(PROJECT_ID, { name: 'Sales', slug: 'sales-tools', description: '' }, ACTOR),
			).rejects.toBeInstanceOf(NotFoundError);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...ACTOR,
				action: 'create_server',
				errorReason: 'not_found',
				errorName: 'NotFoundError',
			});
		});

		it('emits update_server failure with serverId when DTO has no slug change', async () => {
			const { service, events } = setup();

			await expect(service.update(PROJECT_ID, SERVER_ID, {}, ACTOR)).rejects.toBeInstanceOf(
				BadRequestError,
			);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...ACTOR,
				action: 'update_server',
				errorReason: 'validation',
				errorName: 'BadRequestError',
				serverId: SERVER_ID,
			});
		});

		it('emits change_url failure with serverId when DTO includes a slug change', async () => {
			const { service, servers, events } = setup();
			const reserved = new McpServerUrlReservedError();
			servers.findInProjectForUpdate.mockResolvedValue(serverRow({ slug: 'sales-tools' }));
			servers.changeSlug.mockRejectedValue(reserved);
			const mcpActor = { userId: 'user-2', source: 'mcp' as const };

			await expect(
				service.update(PROJECT_ID, SERVER_ID, { name: 'Renamed', slug: 'reserved-slug' }, mcpActor),
			).rejects.toBe(reserved);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...mcpActor,
				action: 'change_url',
				errorReason: 'conflict',
				errorName: 'McpServerUrlReservedError',
				serverId: SERVER_ID,
			});
		});

		it('emits delete_server failure with serverId and rethrows the exact error', async () => {
			const { service, servers, refreshTokens, events } = setup();
			const dbError = new Error('connection lost: secret');
			servers.findInProject.mockResolvedValue(serverRow());
			refreshTokens.deleteForResource.mockRejectedValue(dbError);

			await expect(service.delete(PROJECT_ID, SERVER_ID, ACTOR)).rejects.toBe(dbError);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...ACTOR,
				action: 'delete_server',
				errorReason: 'unexpected',
				errorName: 'Error',
				serverId: SERVER_ID,
			});
		});

		it('emits delete_server not_found when server does not exist', async () => {
			const { service, servers, events } = setup();
			servers.findInProject.mockResolvedValue(null);

			await expect(service.delete(PROJECT_ID, SERVER_ID, ACTOR)).rejects.toBeInstanceOf(
				McpServerNotFoundError,
			);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...ACTOR,
				action: 'delete_server',
				errorReason: 'not_found',
				errorName: 'McpServerNotFoundError',
				serverId: SERVER_ID,
			});
		});

		it('sends no failure event when create saved the server and the response read throws', async () => {
			const { service, servers, events } = setup();
			const readError = new Error('read failed');
			servers.projectExists.mockResolvedValue(true);
			servers.create.mockResolvedValue(serverRow());
			servers.withProjects.mockRejectedValue(readError);

			await expect(
				service.create(PROJECT_ID, { name: 'Sales', slug: 'sales-tools', description: '' }, ACTOR),
			).rejects.toBe(readError);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-created', {
				...ACTOR,
				serverId: SERVER_ID,
				projectId: PROJECT_ID,
			});
		});

		it('emits delete_server failure and keeps the server when the tool count throws', async () => {
			const { service, servers, tools, refreshTokens, events } = setup();
			servers.findInProject.mockResolvedValue(serverRow());
			tools.countByServers.mockRejectedValue(new Error('read failed'));

			await expect(service.delete(PROJECT_ID, SERVER_ID, ACTOR)).rejects.toThrow('read failed');

			expect(servers.softDelete).not.toHaveBeenCalled();
			expect(refreshTokens.deleteForResource).not.toHaveBeenCalled();
			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...ACTOR,
				action: 'delete_server',
				errorReason: 'unexpected',
				errorName: 'Error',
				serverId: SERVER_ID,
			});
		});

		it('emits delete_server failure without serverId when the id is not a valid id', async () => {
			const { service, events } = setup();

			await expect(service.delete(PROJECT_ID, 'not a valid id', ACTOR)).rejects.toBeInstanceOf(
				McpServerNotFoundError,
			);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...ACTOR,
				action: 'delete_server',
				errorReason: 'not_found',
				errorName: 'McpServerNotFoundError',
			});
		});
	});
});
