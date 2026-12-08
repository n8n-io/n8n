import type { EventService } from '@n8n/backend-services';
import type { UserRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { McpServer } from '../database/entities/mcp-server.entity';
import type { McpServerRepository } from '../database/repositories/mcp-server.repository';
import type { McpServerConnectorsService } from '../services/mcp-server-connectors.service';
import type { McpServerProtectedResource } from '../services/mcp-server-protected-resource.service';
import { McpServerShareService } from '../services/mcp-server-share.service';
import type { McpServerToolsService } from '../services/mcp-server-tools.service';

describe('McpServerShareService.trackPublicClick', () => {
	function setup() {
		const resources = mock<McpServerProtectedResource>();
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolsService>();
		const users = mock<UserRepository>();
		const events = mock<EventService>();
		const connectorTools = mock<McpServerConnectorsService>();
		connectorTools.exposedToolsOfServer.mockResolvedValue([]);
		const service = new McpServerShareService(
			resources,
			servers,
			tools,
			users,
			events,
			connectorTools,
		);
		return { service, resources, events };
	}

	it('emits mcp-server-share-clicked when the server exists and returns true', async () => {
		const { service, resources, events } = setup();
		resources.findServer.mockResolvedValue(mock<McpServer>({ id: 'server-1' }));

		const result = await service.trackPublicClick('sales-tools', {
			client: 'cursor',
			method: 'deep_link',
		});

		expect(result).toBe(true);
		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-share-clicked', {
			serverId: 'server-1',
			client: 'cursor',
			method: 'deep_link',
		});
	});

	it('returns false and emits nothing when the server is not found or disabled', async () => {
		const { service, resources, events } = setup();
		resources.findServer.mockResolvedValue(null);

		const result = await service.trackPublicClick('unknown', {
			client: 'claude-ai',
			method: 'copy_url',
		});

		expect(result).toBe(false);
		expect(events.emit).not.toHaveBeenCalled();
	});
});

describe('McpServerShareService.shareFor', () => {
	it('names the connector of each connector tool, so the page can group them', async () => {
		const resources = mock<McpServerProtectedResource>();
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolsService>();
		const connectorTools = mock<McpServerConnectorsService>();
		const server = mock<McpServer>({
			id: 'server-1',
			slug: 'sales-tools',
			name: 'Sales tools',
			projectId: 'project-1',
			description: 'Tools for sales',
		});
		resources.findServer.mockResolvedValue(server);
		resources.canConnect.mockResolvedValue(true);
		resources.serverUrl.mockReturnValue('https://acme.n8n.cloud/mcp-servers/sales-tools');
		servers.withProjects.mockResolvedValue([
			{ server, project: { name: 'Sales', type: 'team' } },
		] as Awaited<ReturnType<McpServerRepository['withProjects']>>);
		tools.listTools.mockResolvedValue([]);
		connectorTools.exposedToolsOfServer.mockResolvedValue([
			{
				exposedName: 'notion_search',
				description: 'Search pages.',
				connector: { name: 'notion', metadata: { title: 'Team wiki' } },
			},
			{
				exposedName: 'linear_list_issues',
				description: 'List issues.',
				connector: { name: 'linear' },
			},
		] as Awaited<ReturnType<McpServerConnectorsService['exposedToolsOfServer']>>);
		const service = new McpServerShareService(
			resources,
			servers,
			tools,
			mock<UserRepository>(),
			mock<EventService>(),
			connectorTools,
		);

		const share = await service.shareFor('sales-tools', mock({ id: 'user-1' }));

		expect(share?.canConnect && share.tools).toEqual([
			{
				toolName: 'notion_search',
				description: 'Search pages.',
				connector: 'notion',
				connectorTitle: 'Team wiki',
			},
			{ toolName: 'linear_list_issues', description: 'List issues.', connector: 'linear' },
		]);
	});
});
