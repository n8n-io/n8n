import { mock } from 'vitest-mock-extended';

import type { McpServerRepository } from '../database/repositories/mcp-server.repository';
import type { CustomMcpServersGate } from '../services/custom-mcp-servers-gate';
import { McpServerUsageProviderService } from '../services/mcp-server-usage-provider.service';

function setup({ enabled = true } = {}) {
	const servers = mock<McpServerRepository>();
	const gate = mock<CustomMcpServersGate>();
	gate.isEnabled.mockResolvedValue(enabled);
	return { servers, provider: new McpServerUsageProviderService(servers, gate) };
}

describe('McpServerUsageProviderService', () => {
	it('lists the servers that use each workflow', async () => {
		const { servers, provider } = setup();
		servers.findUsages.mockResolvedValue([
			{ serverId: 'server-1', targetId: 'wf-1', versions: ['draft', 'published'] },
			{ serverId: 'server-2', targetId: 'wf-1', versions: ['draft'] },
		]);

		await expect(provider.findMcpServerUsages('workflow', ['wf-1', 'wf-2'])).resolves.toEqual([
			{ serverId: 'server-1', resourceId: 'wf-1', versions: ['draft', 'published'] },
			{ serverId: 'server-2', resourceId: 'wf-1', versions: ['draft'] },
		]);
		expect(servers.findUsages).toHaveBeenCalledWith('workflow', ['wf-1', 'wf-2']);
	});

	it.each(['agent', 'skill'] as const)('lists the servers that use each %s', async (kind) => {
		const { servers, provider } = setup();
		servers.findUsages.mockResolvedValue([
			{ serverId: 'server-1', targetId: 'id-1', versions: ['published'] },
		]);

		await expect(provider.findMcpServerUsages(kind, ['id-1'])).resolves.toEqual([
			{ serverId: 'server-1', resourceId: 'id-1', versions: ['published'] },
		]);
		expect(servers.findUsages).toHaveBeenCalledWith(kind, ['id-1']);
	});

	it.each(['credential', 'dataTable'] as const)(
		'finds no server for a %s, without a query',
		async (resourceType) => {
			const { servers, provider } = setup();

			await expect(provider.findMcpServerUsages(resourceType, ['id-1'])).resolves.toEqual([]);
			expect(servers.findUsages).not.toHaveBeenCalled();
		},
	);

	it('finds no server while custom MCP servers are off', async () => {
		const { servers, provider } = setup({ enabled: false });

		await expect(provider.findMcpServerUsages('workflow', ['wf-1'])).resolves.toEqual([]);
		expect(servers.findUsages).not.toHaveBeenCalled();
	});

	it('gives the name and the project of each server', async () => {
		const { servers, provider } = setup();
		const summary = { id: 'server-1', name: 'Sales tools', projectId: 'project-1' };
		servers.findSummaries.mockResolvedValue([summary]);

		await expect(provider.findMcpServerSummaries(['server-1'])).resolves.toEqual([summary]);
	});
});
