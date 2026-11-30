import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { effectScope, ref, type EffectScope } from 'vue';
import type { McpRegistryServerResponse } from '@n8n/api-types';

const fetchMcpRegistryCatalog = vi.fn();
const getWorkflow = vi.fn();
const fetchWallet = vi.fn();
const getThreadMetadata = vi.fn();
const updateThreadMetadata = vi.fn();
const latestBuild = ref<{ workflowId: string; toolCallId: string } | undefined>();
const latestRuns = ref(new Map<string, { executionId: string; status: 'success' | 'error' }>());
const aiGateway = { balance: 5 as number | undefined, fetchWallet };
const settings = { isAiGatewayEnabled: true };

vi.mock('@/features/shared/toolsConnection/mcpRegistry.api', () => ({
	fetchMcpRegistryCatalog: (...args: unknown[]) => fetchMcpRegistryCatalog(...args),
}));
vi.mock('@/app/api/workflows', () => ({
	getWorkflow: (...args: unknown[]) => getWorkflow(...args),
}));
vi.mock('@/app/stores/aiGateway.store', () => ({ useAiGatewayStore: () => aiGateway }));
vi.mock('@n8n/stores/settings.store', () => ({ useSettingsStore: () => settings }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));
vi.mock('../../instanceAi.store', () => ({
	useInstanceAiStore: () => ({ getThreadMetadata, updateThreadMetadata }),
}));
vi.mock('../../canvasPreview.utils', () => ({
	getLatestBuildResult: () => latestBuild.value,
	getExecutionResultsByWorkflow: () => latestRuns.value,
}));

import { useGatewayActionsOffer } from '../useGatewayActionsOffer';

const searchTheWeb = {
	slug: 'n8n-connect-search-the-web',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
	title: 'Search the web',
	icons: [{ src: 'https://example.com/search.svg' }],
	status: 'active',
	aiGatewayKind: 'action',
} as unknown as McpRegistryServerResponse;

// Each test stops its scope, so a watcher of an earlier test cannot call the mocks.
let scope: EffectScope | undefined;

function setup(options: { isStreaming?: boolean; attachedSlugs?: string[] } = {}) {
	const isStreaming = ref(options.isStreaming ?? false);
	const attachedSlugs = ref(options.attachedSlugs ?? []);
	scope = effectScope();
	const result = scope.run(() =>
		useGatewayActionsOffer({
			threadId: 'thread-1',
			artifactTurns: [],
			isStreaming,
			attachedSlugs,
		}),
	);
	if (!result) throw new Error('The composable did not run');
	return { ...result, isStreaming, attachedSlugs };
}

describe('useGatewayActionsOffer', () => {
	afterEach(() => {
		scope?.stop();
		scope = undefined;
	});

	beforeEach(() => {
		vi.clearAllMocks();
		latestBuild.value = { workflowId: 'wf-1', toolCallId: 'tc-1' };
		latestRuns.value = new Map([['wf-1', { executionId: 'ex-1', status: 'success' }]]);
		aiGateway.balance = 5;
		settings.isAiGatewayEnabled = true;
		fetchMcpRegistryCatalog.mockResolvedValue([searchTheWeb]);
		getWorkflow.mockResolvedValue({ nodes: [{ type: 'n8n-nodes-base.slack' }] });
		getThreadMetadata.mockReturnValue({});
	});

	it('offers the actions after a build whose test run worked', async () => {
		const { offer } = setup();
		await flushPromises();

		expect(offer.value).toEqual({
			workflowId: 'wf-1',
			chips: [
				{
					slug: searchTheWeb.slug,
					nodeTypeName: searchTheWeb.nodeTypeName,
					title: 'Search the web',
					iconUrl: 'https://example.com/search.svg',
				},
			],
		});
		expect(fetchWallet).toHaveBeenCalled();
		expect(getWorkflow).toHaveBeenCalledWith({}, 'wf-1');
	});

	// Nothing loads for a card the user would not see.
	it.each<[string, () => void]>([
		['while the run is going', () => {}],
		['without a build', () => (latestBuild.value = undefined)],
		[
			'when the test run failed',
			() => latestRuns.value.set('wf-1', { executionId: 'ex-1', status: 'error' }),
		],
		['when Gateway credits are off', () => (settings.isAiGatewayEnabled = false)],
	])('loads nothing %s', async (name, arrange) => {
		arrange();
		const { offer } = setup({ isStreaming: name === 'while the run is going' });
		await flushPromises();

		expect(offer.value).toBeNull();
		expect(fetchMcpRegistryCatalog).not.toHaveBeenCalled();
		expect(getWorkflow).not.toHaveBeenCalled();
	});

	it('shows the offer once the run settles', async () => {
		const { offer, isStreaming } = setup({ isStreaming: true });
		await flushPromises();
		expect(offer.value).toBeNull();

		isStreaming.value = false;
		await flushPromises();

		expect(offer.value?.chips).toHaveLength(1);
	});

	// After the Assistant adds the actions, the next run shows the new nodes.
	it('reads the workflow again after a new run', async () => {
		const { offer } = setup();
		await flushPromises();
		getWorkflow.mockResolvedValue({ nodes: [{ type: searchTheWeb.nodeTypeName }] });

		latestRuns.value = new Map([['wf-1', { executionId: 'ex-2', status: 'success' }]]);
		await flushPromises();

		expect(getWorkflow).toHaveBeenCalledTimes(2);
		expect(offer.value).toBeNull();
	});

	it('moves an attached action out of the row', async () => {
		const { offer, attachedSlugs } = setup();
		await flushPromises();

		attachedSlugs.value = [searchTheWeb.slug];

		expect(offer.value).toEqual({ workflowId: 'wf-1', chips: [] });
	});

	it('shows no offer when loading the workflow fails', async () => {
		getWorkflow.mockRejectedValue(new Error('gone'));
		const { offer } = setup();
		await flushPromises();

		expect(offer.value).toBeNull();
	});

	it('stores the dismissal for this workflow in the thread', async () => {
		getThreadMetadata.mockReturnValue({ dismissedContextKeys: ['test-agent:agent-1'] });
		const { dismiss } = setup();
		await flushPromises();

		await dismiss();

		expect(updateThreadMetadata).toHaveBeenCalledWith('thread-1', {
			dismissedContextKeys: ['test-agent:agent-1', 'gateway-actions:wf-1'],
		});
	});
});
