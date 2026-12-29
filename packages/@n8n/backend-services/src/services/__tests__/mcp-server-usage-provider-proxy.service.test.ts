import { mock } from 'vitest-mock-extended';

import {
	McpServerUsageProviderProxy,
	type McpServerUsageProvider,
} from '../mcp-server-usage-provider-proxy.service';

describe('McpServerUsageProviderProxy', () => {
	it('finds no servers before the mcp-servers module registers a provider', async () => {
		const proxy = new McpServerUsageProviderProxy();

		await expect(proxy.findMcpServerUsages('workflow', ['wf-1'])).resolves.toEqual([]);
		await expect(proxy.findMcpServerSummaries(['server-1'])).resolves.toEqual([]);
	});

	it('asks the registered provider', async () => {
		const provider = mock<McpServerUsageProvider>();
		const usage = { serverId: 'server-1', resourceId: 'wf-1', versions: ['published' as const] };
		provider.findMcpServerUsages.mockResolvedValue([usage]);
		provider.findMcpServerSummaries.mockResolvedValue([
			{ id: 'server-1', name: 'Sales tools', projectId: 'project-1' },
		]);
		const proxy = new McpServerUsageProviderProxy();
		proxy.registerProvider(provider);

		await expect(proxy.findMcpServerUsages('workflow', ['wf-1'])).resolves.toEqual([usage]);
		await expect(proxy.findMcpServerSummaries(['server-1'])).resolves.toEqual([
			{ id: 'server-1', name: 'Sales tools', projectId: 'project-1' },
		]);
		expect(provider.findMcpServerUsages).toHaveBeenCalledWith('workflow', ['wf-1']);
	});
});
