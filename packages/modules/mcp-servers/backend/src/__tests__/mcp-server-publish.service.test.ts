import type { EventService } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';

import type { McpServerBlockRepository } from '../database/repositories/mcp-server-block.repository';
import type { McpServerConnectionRepository } from '../database/repositories/mcp-server-connection.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import type {
	McpServerRecord,
	McpServerRepository,
} from '../database/repositories/mcp-server.repository';
import type { RefreshTokenPort } from '../ports/refresh-token.port';
import type { McpServerDraftsService } from '../services/mcp-server-drafts.service';
import type { McpServerProtectedResource } from '../services/mcp-server-protected-resource.service';
import { McpServerPublishService } from '../services/mcp-server-publish.service';
import type { McpServerToolsService } from '../services/mcp-server-tools.service';

const SERVER_ID = '0198c5a0-0000-7000-8000-000000000001';
const DRAFT_VERSION_ID = '0198c5a0-0000-7000-8000-000000000002';

describe('McpServerPublishService', () => {
	it('does not publish when the tool count fails', async () => {
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const toolsService = mock<McpServerToolsService>();
		const drafts = mock<McpServerDraftsService>();
		servers.findInProject.mockResolvedValue(
			mock<McpServerRecord>({ id: SERVER_ID, draftVersionId: DRAFT_VERSION_ID }),
		);
		servers.findPublishedInProject.mockResolvedValue(null);
		tools.listByVersion.mockResolvedValue([]);
		tools.countByVersions.mockRejectedValue(new Error('read failed'));
		toolsService.publishBlockers.mockResolvedValue([]);
		const service = new McpServerPublishService(
			servers,
			tools,
			mock<McpServerConnectionRepository>(),
			mock<McpServerBlockRepository>(),
			toolsService,
			drafts,
			mock<McpServerProtectedResource>(),
			mock<RefreshTokenPort>(),
			mock<EventService>(),
		);

		await expect(
			service.publish(
				'project-1',
				SERVER_ID,
				{ draftVersionId: DRAFT_VERSION_ID, versionName: 'Numbers' },
				{ userId: 'user-1', source: 'ui' },
			),
		).rejects.toThrow('read failed');

		expect(drafts.publish).not.toHaveBeenCalled();
	});
});
