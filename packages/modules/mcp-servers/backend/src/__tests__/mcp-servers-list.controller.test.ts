import type { McpServerUsageQueryDto } from '@n8n/api-types';
import type { AuthenticatedRequest, User } from '@n8n/db';
import { NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { McpServersListController } from '../controllers/mcp-servers-list.controller';
import type { CustomMcpServersGate } from '../services/custom-mcp-servers-gate';
import type { McpServersService } from '../services/mcp-servers.service';

describe('McpServersListController.usedBy', () => {
	const service = mock<McpServersService>();
	const gate = mock<CustomMcpServersGate>();
	const controller = new McpServersListController(service, gate);
	const user = mock<User>();
	const query = { kind: 'skill', targetId: 'skill-1' } as McpServerUsageQueryDto;

	beforeEach(() => {
		vi.clearAllMocks();
		gate.assertEnabled.mockResolvedValue(undefined);
	});

	it('lists the servers that use the resource, for the user', async () => {
		const usage = { servers: [{ id: 'server-1', name: 'Sales tools', projectId: 'project-1' }] };
		service.listUsing.mockResolvedValue(usage);

		await expect(
			controller.usedBy(mock<AuthenticatedRequest>({ user }), undefined, query),
		).resolves.toBe(usage);
		expect(service.listUsing).toHaveBeenCalledWith(user, 'skill', 'skill-1');
	});

	it('lists nothing when custom MCP servers are off', async () => {
		gate.assertEnabled.mockRejectedValue(new NotFoundError('Not found'));

		await expect(
			controller.usedBy(mock<AuthenticatedRequest>({ user }), undefined, query),
		).rejects.toBeInstanceOf(NotFoundError);
		expect(service.listUsing).not.toHaveBeenCalled();
	});
});
