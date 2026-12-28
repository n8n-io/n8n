import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { useSettingsStore } from '@n8n/stores/settings.store';
import type { VNode } from 'vue';

import { mcpServerUsageNotice } from './mcp-server-usage';

const api = vi.hoisted(() => ({ getMcpServerUsage: vi.fn() }));
vi.mock('./mcp-servers.api', () => api);

const usage = {
	servers: [{ id: 'server-1', name: 'Sales tools', projectId: 'project-1' }],
	hiddenCount: 0,
};

function setUp({ active = true, flag = true, enabled = true } = {}) {
	const settingsStore = useSettingsStore();
	settingsStore.isModuleActive = (id: string) => active && id === 'mcp-servers';
	settingsStore.moduleSettings = { 'mcp-servers': { enabled } };
	capabilityRegistry.provide(capabilities.customMcpServersEnabled, () => flag);
}

describe('mcpServerUsageNotice', () => {
	afterEach(() => {
		capabilityRegistry.clear();
		vi.clearAllMocks();
	});

	it('lists the servers that use the resource', async () => {
		setUp();
		api.getMcpServerUsage.mockResolvedValue(usage);

		const notice = await mcpServerUsageNotice('workflow', 'wf-1');

		expect(api.getMcpServerUsage).toHaveBeenCalledWith(expect.anything(), 'workflow', 'wf-1');
		const { getByTestId } = createComponentRenderer({ render: () => notice as VNode })();
		expect(getByTestId('mcp-server-usage-notice')).toHaveTextContent('Sales tools');
	});

	it('gives nothing when no server uses the resource', async () => {
		setUp();
		api.getMcpServerUsage.mockResolvedValue({ servers: [], hiddenCount: 0 });

		await expect(mcpServerUsageNotice('agent', 'agent-1')).resolves.toBeNull();
	});

	it('gives nothing when the lookup fails, so the archive or the delete goes on', async () => {
		setUp();
		api.getMcpServerUsage.mockRejectedValue(new Error('Network error'));

		await expect(mcpServerUsageNotice('skill', 'skill-1')).resolves.toBeNull();
	});

	it.each([
		['the module is not active', { active: false }],
		['the flag is off', { flag: false }],
		['the admin switch is off', { enabled: false }],
	])('asks nothing when %s', async (_case, options) => {
		setUp(options);

		await expect(mcpServerUsageNotice('workflow', 'wf-1')).resolves.toBeNull();
		expect(api.getMcpServerUsage).not.toHaveBeenCalled();
	});
});
