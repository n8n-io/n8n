import { effectScope } from 'vue';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { McpRegistryServerResponse } from '@n8n/api-types';

const fetchMcpRegistryCatalog = vi.fn();

vi.mock('@/features/shared/toolsConnection/mcpRegistry.api', () => ({
	fetchMcpRegistryCatalog: (...args: unknown[]) => fetchMcpRegistryCatalog(...args),
}));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));

import { useGatewayActionChips } from '@/features/ai/instanceAi/composables/useGatewayActionChips';

const searchTheWeb = {
	slug: 'n8n-connect-search-the-web',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
	title: 'Search the web',
	icons: [],
	status: 'active',
	aiGatewayKind: 'action',
	tags: ['news'],
} as unknown as McpRegistryServerResponse;

describe('useGatewayActionChips', () => {
	let scope: ReturnType<typeof effectScope>;
	function setup() {
		const catalog = scope.run(() => useGatewayActionChips());
		if (!catalog) throw new Error('Missing scope');
		return catalog;
	}
	afterEach(() => scope.stop());
	beforeEach(() => {
		scope = effectScope();
		fetchMcpRegistryCatalog.mockReset();
	});

	it('loads the actions once for calls that run at the same time', async () => {
		fetchMcpRegistryCatalog.mockResolvedValue([searchTheWeb]);
		const { actions, load } = setup();

		await Promise.all([load(), setup().load()]);

		expect(fetchMcpRegistryCatalog).toHaveBeenCalledTimes(1);
		expect(actions.value.map(({ slug }) => slug)).toEqual([searchTheWeb.slug]);
	});

	it('keeps a loaded list, so a later call sends no request', async () => {
		fetchMcpRegistryCatalog.mockResolvedValue([searchTheWeb]);
		const { load } = setup();

		await load();
		await load();

		expect(fetchMcpRegistryCatalog).toHaveBeenCalledTimes(1);
	});

	// The actions are an extra: a failed load shows none and lets the next call try again.
	it('leaves the list empty after a failed load, and tries again on the next call', async () => {
		fetchMcpRegistryCatalog.mockRejectedValueOnce(new Error('offline'));
		fetchMcpRegistryCatalog.mockResolvedValueOnce([searchTheWeb]);
		const { actions, load } = setup();

		await load();
		expect(actions.value).toEqual([]);

		await load();

		expect(fetchMcpRegistryCatalog).toHaveBeenCalledTimes(2);
		expect(actions.value.map(({ slug }) => slug)).toEqual([searchTheWeb.slug]);
	});
});
