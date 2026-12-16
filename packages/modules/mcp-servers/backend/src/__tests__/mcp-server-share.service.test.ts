import type { EventService } from '@n8n/backend-services';
import type { UserRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { McpServer } from '../database/entities/mcp-server.entity';
import type { McpServerRepository } from '../database/repositories/mcp-server.repository';
import type { McpServerEventsService } from '../services/mcp-server-events.service';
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
		const service = new McpServerShareService(
			resources,
			servers,
			tools,
			users,
			events,
			mock<McpServerEventsService>(),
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
