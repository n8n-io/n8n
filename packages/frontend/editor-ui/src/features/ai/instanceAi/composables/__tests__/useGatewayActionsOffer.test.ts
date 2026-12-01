import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { effectScope, ref, type EffectScope } from 'vue';
import type { McpRegistryServerResponse } from '@n8n/api-types';
import type { ArtifactTurn } from '../../artifactTurns';

const fetchMcpRegistryCatalog = vi.fn();
const getWorkflow = vi.fn();
const fetchWallet = vi.fn();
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
// The helpers find the build and its run only in the turns that hold the build reply.
const hasBuildReply = (turns: Array<{ id: string }>) =>
	turns.some(({ id }) => id === 'build-reply');
vi.mock('../../canvasPreview.utils', () => ({
	getLatestBuildResult: (turns: Array<{ id: string }>) =>
		hasBuildReply(turns) ? latestBuild.value : undefined,
	getExecutionResultsByWorkflow: (turns: Array<{ id: string }>) =>
		hasBuildReply(turns) ? latestRuns.value : new Map(),
}));

import { useGatewayActionsOffer } from '../useGatewayActionsOffer';

const searchTheWeb = {
	slug: 'n8n-connect-search-the-web',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
	title: 'Search the web',
	icons: [{ src: 'https://example.com/search.svg' }],
	status: 'active',
	aiGatewayKind: 'action',
	tags: ['news'],
} as unknown as McpRegistryServerResponse;

function turn(role: ArtifactTurn['role'], id = `${role}-turn`): ArtifactTurn {
	return { id, role, isLive: false, toolCalls: [] };
}

const buildReply = [turn('user'), turn('assistant', 'build-reply')];
// A later question, and a reply that only answers it.
const answerReply = [...buildReply, turn('user', 'question'), turn('assistant', 'answer')];

// Each test stops its scope, so a watcher of an earlier test cannot call the mocks.
let scope: EffectScope | undefined;

function setup(options: { isStreaming?: boolean; attachedSlugs?: string[] } = {}) {
	const isStreaming = ref(options.isStreaming ?? false);
	const attachedSlugs = ref(options.attachedSlugs ?? []);
	const artifactTurns = ref<ArtifactTurn[]>(buildReply);
	const requestText = ref('Send me the news every morning');
	const hiddenSlugs = ref<string[]>([]);
	scope = effectScope();
	const offer = scope.run(() =>
		useGatewayActionsOffer({
			artifactTurns,
			requestText,
			isStreaming,
			attachedSlugs,
			hiddenSlugs,
		}),
	);
	if (!offer) throw new Error('The composable did not run');
	return { offer, isStreaming, attachedSlugs, artifactTurns, requestText, hiddenSlugs };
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
		getWorkflow.mockResolvedValue({ nodes: [{ type: 'n8n-nodes-base.slack', name: 'Slack' }] });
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
					tags: ['news'],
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
		getWorkflow.mockResolvedValue({
			nodes: [{ type: searchTheWeb.nodeTypeName, name: 'Search the web' }],
		});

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

	it('leaves out the actions picked in the @ menu', async () => {
		const { offer, hiddenSlugs } = setup();
		await flushPromises();

		hiddenSlugs.value = [searchTheWeb.slug];

		expect(offer.value).toBeNull();
	});

	it('offers nothing when no action fits the request', async () => {
		const { offer, requestText } = setup();
		requestText.value = 'Add each form entry to a sheet';
		await flushPromises();

		expect(offer.value).toBeNull();
	});

	describe('under a reply that only answers a question', () => {
		it('offers the actions that the question names', async () => {
			const { offer, artifactTurns, requestText } = setup();
			artifactTurns.value = answerReply;
			requestText.value = 'What is the best way to get the news too?';
			await flushPromises();

			expect(offer.value?.chips.map(({ slug }) => slug)).toEqual([searchTheWeb.slug]);
		});

		// Most answers name no task: they must not cost a wallet or workflow request.
		it('loads nothing more when the question names no task', async () => {
			const { offer, artifactTurns, requestText } = setup();
			await flushPromises();
			vi.clearAllMocks();

			artifactTurns.value = answerReply;
			requestText.value = 'Thanks, can you rename it?';
			await flushPromises();

			expect(offer.value).toBeNull();
			expect(fetchWallet).not.toHaveBeenCalled();
			expect(getWorkflow).not.toHaveBeenCalled();
		});
	});

	// The offer belongs to the build reply, so any later message takes it away.
	it('takes the offer away once the user sends another message', async () => {
		const { offer, artifactTurns } = setup();
		await flushPromises();
		expect(offer.value).not.toBeNull();

		artifactTurns.value = [...buildReply, turn('user')];
		await flushPromises();

		expect(offer.value).toBeNull();
	});
});
