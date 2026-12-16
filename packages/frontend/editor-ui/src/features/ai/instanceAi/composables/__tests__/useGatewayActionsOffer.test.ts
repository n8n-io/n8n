import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { effectScope, ref, type EffectScope } from 'vue';
import type { McpRegistryServerResponse } from '@n8n/api-types';
import type { ArtifactToolCall, ArtifactTurn } from '@/features/ai/instanceAi/artifactTurns';

const fetchMcpRegistryCatalog = vi.fn();
const getWorkflow = vi.fn();
const getAgent = vi.fn();
const fetchWallet = vi.fn();
const latestBuild = ref<{ workflowId: string; toolCallId: string } | undefined>();
const latestRuns = ref(new Map<string, { executionId: string; status: 'success' | 'error' }>());
const aiGateway = { balance: 5 as number | undefined, fetchWallet };
const settings = { isAiGatewayEnabled: true };
const adoptionNudges = { isInExperiment: true, shouldShowNudges: true, trackExposure: vi.fn() };

vi.mock('@/features/shared/toolsConnection/mcpRegistry.api', () => ({
	fetchMcpRegistryCatalog: (...args: unknown[]) => fetchMcpRegistryCatalog(...args),
}));
vi.mock('@/app/api/workflows', () => ({
	getWorkflow: (...args: unknown[]) => getWorkflow(...args),
}));
vi.mock('@/app/stores/aiGateway.store', () => ({ useAiGatewayStore: () => aiGateway }));
vi.mock('@n8n/stores/settings.store', () => ({ useSettingsStore: () => settings }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));
vi.mock(
	'@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store',
	() => ({ useGatewayCreditsAdoptionNudgesStore: () => adoptionNudges }),
);
vi.mock('@/features/agents/composables/useAgentApi', () => ({
	getAgent: (...args: unknown[]) => getAgent(...args),
}));
// The helpers find the workflow build, and its run, only in the `build` tool call.
const hasBuildCall = (turns: ArtifactTurn[]) =>
	turns.some(({ toolCalls }) => toolCalls.some(({ toolCallId }) => toolCallId === 'build'));
vi.mock('@/features/ai/instanceAi/canvasPreview.utils', () => ({
	getBuildResult: (toolCall: ArtifactToolCall) =>
		toolCall.toolCallId === 'build' ? latestBuild.value : undefined,
	getExecutionResultsByWorkflow: (turns: ArtifactTurn[]) =>
		hasBuildCall(turns) ? latestRuns.value : new Map(),
}));

import { useGatewayActionsOffer } from '@/features/ai/instanceAi/composables/useGatewayActionsOffer';

const searchTheWeb = {
	slug: 'n8n-connect-search-the-web',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
	title: 'Search the web',
	icons: [{ src: 'https://example.com/search.svg' }],
	status: 'active',
	aiGatewayKind: 'action',
	tags: ['news'],
} as unknown as McpRegistryServerResponse;

function turn(
	role: ArtifactTurn['role'],
	id = `${role}-turn`,
	toolCalls: ArtifactToolCall[] = [],
): ArtifactTurn {
	return { id, role, isLive: false, toolCalls };
}

const buildCall: ArtifactToolCall = {
	toolCallId: 'build',
	toolName: 'workflow_builder_build_workflow',
	args: {},
	isLoading: false,
};
const agentChange: ArtifactToolCall = {
	toolCallId: 'agent-change',
	toolName: 'agent_builder_patch_config',
	args: {},
	result: { configMutated: true, agentId: 'agent-1', projectId: 'p-1' },
	isLoading: false,
};

const buildReply = [turn('user'), turn('assistant', 'build-reply', [buildCall])];
const agentReply = [turn('user'), turn('assistant', 'agent-reply', [agentChange])];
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
		adoptionNudges.isInExperiment = true;
		adoptionNudges.shouldShowNudges = true;
		fetchMcpRegistryCatalog.mockResolvedValue([searchTheWeb]);
		getWorkflow.mockResolvedValue({ nodes: [{ type: 'n8n-nodes-base.slack', name: 'Slack' }] });
	});

	it('skips catalog requests outside the experiment', async () => {
		adoptionNudges.isInExperiment = false;
		setup();
		await flushPromises();
		expect(fetchMcpRegistryCatalog).not.toHaveBeenCalled();
		expect(adoptionNudges.trackExposure).not.toHaveBeenCalled();
	});

	it('offers the actions after a build whose test run worked', async () => {
		const { offer } = setup();
		await flushPromises();

		expect(offer.value).toEqual({
			targetId: 'wf-1',
			targetType: 'workflow',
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

	describe('adoption experiment', () => {
		it('tracks the exposure when an offer applies', async () => {
			setup();
			await flushPromises();

			expect(adoptionNudges.trackExposure).toHaveBeenCalledWith('assistant_offer');
		});

		it('shows no offer to the control group, but still tracks the exposure', async () => {
			adoptionNudges.shouldShowNudges = false;
			const { offer } = setup();
			await flushPromises();

			expect(offer.value).toBeNull();
			expect(adoptionNudges.trackExposure).toHaveBeenCalledWith('assistant_offer');
		});

		it('tracks no exposure when no offer applies', async () => {
			latestRuns.value.set('wf-1', { executionId: 'ex-1', status: 'error' });
			setup();
			await flushPromises();

			expect(adoptionNudges.trackExposure).not.toHaveBeenCalled();
		});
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

	// The send of the draft adds the attached action, so the card has nothing left to add.
	it('shows no card once the draft attaches every offered action', async () => {
		const { offer, attachedSlugs } = setup();
		await flushPromises();

		attachedSlugs.value = [searchTheWeb.slug];

		expect(offer.value).toBeNull();
	});

	it('shows no offer when loading the workflow fails', async () => {
		getWorkflow.mockRejectedValue(new Error('gone'));
		const { offer } = setup();
		await flushPromises();

		expect(offer.value).toBeNull();
	});

	it('does not count the previous workflow’s nodes while loading a new build', async () => {
		const { isStreaming, offer } = setup();
		await flushPromises();
		expect(offer.value).not.toBeNull();
		isStreaming.value = true;
		await flushPromises();
		adoptionNudges.trackExposure.mockClear();
		getWorkflow.mockResolvedValue({ nodes: [{ type: searchTheWeb.nodeTypeName, name: 'Search' }] });
		latestBuild.value = { workflowId: 'wf-2', toolCallId: 'tc-2' };
		latestRuns.value = new Map([['wf-2', { executionId: 'ex-2', status: 'success' }]]);
		isStreaming.value = false;
		await flushPromises();
		expect(offer.value).toBeNull();
		expect(adoptionNudges.trackExposure).not.toHaveBeenCalled();
	});

	it('keeps the offer of a newer build when the load of an older build fails later', async () => {
		let failOlderLoad: (error: Error) => void = () => {};
		getWorkflow.mockReturnValueOnce(
			new Promise((_resolve, reject) => {
				failOlderLoad = reject;
			}),
		);
		const { offer } = setup();
		await flushPromises();

		latestBuild.value = { workflowId: 'wf-2', toolCallId: 'tc-2' };
		latestRuns.value = new Map([['wf-2', { executionId: 'ex-2', status: 'success' }]]);
		await flushPromises();
		expect(offer.value?.targetId).toBe('wf-2');

		failOlderLoad(new Error('gone'));
		await flushPromises();

		expect(offer.value?.targetId).toBe('wf-2');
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

	// On par with a workflow: the actions would become MCP servers of the Agent.
	describe('after an Agent build', () => {
		const agent = (config: Record<string, unknown>) => ({ name: 'Research assistant', config });

		beforeEach(() => {
			getAgent.mockResolvedValue(agent({ instructions: 'Summarize the news for me' }));
		});

		it('offers the actions that fit the Agent config', async () => {
			const { offer, artifactTurns, requestText } = setup();
			await flushPromises();
			getWorkflow.mockClear();
			artifactTurns.value = agentReply;
			requestText.value = 'Build a chat agent';
			await flushPromises();

			expect(offer.value).toMatchObject({
				targetId: 'agent-1',
				targetType: 'agent',
				chips: [{ slug: searchTheWeb.slug }],
			});
			expect(getAgent).toHaveBeenCalledWith({}, 'p-1', 'agent-1');
			expect(getWorkflow).not.toHaveBeenCalled();
		});

		it('leaves out an action that the Agent already has as an MCP server', async () => {
			getAgent.mockResolvedValue(
				agent({
					instructions: 'Summarize the news for me',
					mcpServers: [
						{ name: 'Search the web', metadata: { nodeTypeName: searchTheWeb.nodeTypeName } },
					],
				}),
			);
			const { offer, artifactTurns } = setup();
			artifactTurns.value = agentReply;
			await flushPromises();

			expect(offer.value).toBeNull();
		});

		it.each([
			{ toolName: 'agent_builder_call_agent', error: 'The model refused' },
			{ toolName: 'agent_builder_call_agent', result: { status: 'error' } },
			{ toolName: 'call_agent', result: { status: 'error' } },
		])('skips an offer after a failed test %o', async (failure) => {
			const failedCall: ArtifactToolCall = {
				toolCallId: 'call',
				...failure,
				args: {},
				isLoading: false,
			};
			const { offer, artifactTurns } = setup();
			artifactTurns.value = [
				turn('user'),
				turn('assistant', 'agent-reply', [agentChange, failedCall]),
			];
			await flushPromises();

			expect(offer.value).toBeNull();
		});

		it('under an answer, uses the Agent when the thread built it after the workflow', async () => {
			const { offer, artifactTurns, requestText } = setup();
			artifactTurns.value = [
				...buildReply,
				...agentReply,
				turn('user', 'question'),
				turn('assistant', 'answer'),
			];
			requestText.value = 'Can it also read the news?';
			await flushPromises();

			expect(offer.value?.targetId).toBe('agent-1');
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
