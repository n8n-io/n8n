import type { EventService, ProjectScopeService } from '@n8n/backend-services';
import type { OperationContext, TransactionRunner } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { McpServer } from '../database/entities/mcp-server.entity';
import type { McpServerBlockRepository } from '../database/repositories/mcp-server-block.repository';
import type { McpServerConnectionRepository } from '../database/repositories/mcp-server-connection.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import type { McpServerRepository } from '../database/repositories/mcp-server.repository';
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
	return { service, servers, tools, connections, blocks, events, refreshTokens };
}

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
});
