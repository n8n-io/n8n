import type { ResolvedDependenciesResult } from '@n8n/api-types';
import { defineComponent, type VNode } from 'vue';

import { mcpServerUsageNotice } from '@/app/utils/mcpServerUsageNotice';

const mocks = vi.hoisted(() => ({
	enabled: vi.fn(() => true),
	fetchDependencies: vi.fn(async () => {}),
	getDependencies: vi.fn<() => ResolvedDependenciesResult | undefined>(),
}));

vi.mock('@/experiments/customMcpServers/customMcpServersEnabled', () => ({
	customMcpServersEnabled: mocks.enabled,
}));
vi.mock('@/app/composables/useDependencies', () => ({
	useDependencies: () => ({
		fetchDependencies: mocks.fetchDependencies,
		getDependencies: mocks.getDependencies,
	}),
}));

const NoticeStub = defineComponent({ name: 'McpServerUsageNotice', render: () => null });
const loadNotice = vi.hoisted(() => vi.fn());
vi.mock('@n8n/frontend-module-mcp-servers', () => ({
	loadMcpServerUsageNotice: loadNotice,
}));

const usedByOneServer: ResolvedDependenciesResult = {
	dependencies: [
		{ type: 'mcpServerUsage', id: 'server-1', name: 'Sales tools', projectId: 'project-1' },
	],
	inaccessibleCount: 0,
};

describe('mcpServerUsageNotice', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.enabled.mockReturnValue(true);
		loadNotice.mockResolvedValue(NoticeStub);
	});

	it('lists the servers that use the resource, and counts only the hidden servers', async () => {
		mocks.getDependencies.mockReturnValue({
			dependencies: [
				{ type: 'mcpServerUsage', id: 'server-1', name: 'Sales tools', projectId: 'project-1' },
				{ type: 'workflowParent', id: 'wf-2', name: 'Caller' },
			],
			inaccessibleCount: 3,
			inaccessibleCountByType: { mcpServerUsage: 1, credentialId: 2 },
		});

		const notice = (await mcpServerUsageNotice('agent', 'agent-1')) as VNode;

		expect(mocks.fetchDependencies).toHaveBeenCalledWith(['agent-1'], 'agent');
		expect(notice.type).toBe(NoticeStub);
		expect(notice.props).toEqual({
			kind: 'agent',
			servers: [{ id: 'server-1', name: 'Sales tools', projectId: 'project-1' }],
			hiddenCount: 1,
		});
	});

	it('leaves out a server that already refuses the resource after a move', async () => {
		mocks.getDependencies.mockReturnValue({
			dependencies: [
				{
					type: 'mcpServerUsage',
					id: 'server-2',
					name: 'Old project server',
					projectId: 'project-2',
					moved: true,
				},
			],
			inaccessibleCount: 1,
		});

		await expect(mcpServerUsageNotice('workflow', 'wf-1')).resolves.toBeNull();
	});

	it('gives nothing when no server uses the resource', async () => {
		mocks.getDependencies.mockReturnValue({
			dependencies: [{ type: 'workflowParent', id: 'wf-2', name: 'Caller' }],
			inaccessibleCount: 1,
			inaccessibleCountByType: { workflowParent: 1 },
		});

		await expect(mcpServerUsageNotice('workflow', 'wf-1')).resolves.toBeNull();
	});

	it('gives nothing when the lookup fails, so the archive or the delete goes on', async () => {
		mocks.getDependencies.mockReturnValue(undefined);

		await expect(mcpServerUsageNotice('skill', 'skill-1')).resolves.toBeNull();
	});

	it('gives nothing when the warning component does not load, so the action goes on', async () => {
		mocks.getDependencies.mockReturnValue(usedByOneServer);
		loadNotice.mockRejectedValue(new Error('Failed to fetch dynamically imported module'));

		await expect(mcpServerUsageNotice('workflow', 'wf-1')).resolves.toBeNull();
	});

	it('asks nothing while custom MCP servers are off', async () => {
		mocks.enabled.mockReturnValue(false);

		await expect(mcpServerUsageNotice('workflow', 'wf-1')).resolves.toBeNull();
		expect(mocks.fetchDependencies).not.toHaveBeenCalled();
	});
});
