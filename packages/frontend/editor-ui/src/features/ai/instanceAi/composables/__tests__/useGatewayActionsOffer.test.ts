import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { effectScope, ref, type EffectScope } from 'vue';
import type { McpRegistryServerResponse } from '@n8n/api-types';
import type { ArtifactToolCall, ArtifactTurn } from '@/features/ai/instanceAi/artifactTurns';

const fetchMcpRegistryCatalog = vi.fn();
const getAgent = vi.fn();
const fetchWallet = vi.fn();
const aiGateway = { balance: 5 as number | undefined, fetchWallet };
const settings = { isAiGatewayEnabled: true };
const adoptionNudges = { isInExperiment: true, shouldShowNudges: true, trackExposure: vi.fn() };

vi.mock('@/features/shared/toolsConnection/mcpRegistry.api', () => ({
	fetchMcpRegistryCatalog: (...args: unknown[]) => fetchMcpRegistryCatalog(...args),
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

function agentChange(toolCallId = 'agent-change', agentId = 'agent-1'): ArtifactToolCall {
	return {
		toolCallId,
		toolName: 'agent_builder_patch_config',
		args: {},
		result: { configMutated: true, agentId, projectId: 'p-1' },
		isLoading: false,
	};
}

const workflowBuild: ArtifactToolCall = {
	toolCallId: 'build',
	toolName: 'workflow_builder_build_workflow',
	args: {},
	result: { success: true, workflowId: 'wf-1' },
	isLoading: false,
};

const agentReply = [turn('user'), turn('assistant', 'agent-reply', [agentChange()])];
// A later question, and a reply that only answers it.
const answerReply = [...agentReply, turn('user', 'question'), turn('assistant', 'answer')];

const agent = (config: Record<string, unknown>) => ({ name: 'Research assistant', config });

// Each test stops its scope, so a watcher of an earlier test cannot call the mocks.
let scope: EffectScope | undefined;

function setup(
	options: { isStreaming?: boolean; canSend?: boolean; attachedSlugs?: string[] } = {},
) {
	const isStreaming = ref(options.isStreaming ?? false);
	const canSend = ref(options.canSend ?? true);
	const attachedSlugs = ref(options.attachedSlugs ?? []);
	const artifactTurns = ref<ArtifactTurn[]>(agentReply);
	const requestText = ref('Send me the news every morning');
	const hiddenSlugs = ref<string[]>([]);
	scope = effectScope();
	const offer = scope.run(() =>
		useGatewayActionsOffer({
			artifactTurns,
			requestText,
			isStreaming,
			canSend,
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
		aiGateway.balance = 5;
		settings.isAiGatewayEnabled = true;
		adoptionNudges.isInExperiment = true;
		adoptionNudges.shouldShowNudges = true;
		fetchMcpRegistryCatalog.mockResolvedValue([searchTheWeb]);
		getAgent.mockResolvedValue(agent({ instructions: 'Summarize the news for me' }));
	});

	it('skips catalog requests outside the experiment', async () => {
		adoptionNudges.isInExperiment = false;
		setup();
		await flushPromises();
		expect(fetchMcpRegistryCatalog).not.toHaveBeenCalled();
		expect(adoptionNudges.trackExposure).not.toHaveBeenCalled();
	});

	it('offers the actions that fit after an Agent build', async () => {
		const { offer } = setup();
		await flushPromises();

		expect(offer.value).toEqual({
			targetId: 'agent-1',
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
		expect(getAgent).toHaveBeenCalledWith({}, 'p-1', 'agent-1');
	});

	// The experiment is about Agents, so a workflow build gets no card.
	it('offers nothing after a workflow build', async () => {
		const { offer, artifactTurns } = setup();
		artifactTurns.value = [turn('user'), turn('assistant', 'build-reply', [workflowBuild])];
		await flushPromises();

		expect(offer.value).toBeNull();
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
			expect(fetchMcpRegistryCatalog).not.toHaveBeenCalled();
			expect(getAgent).not.toHaveBeenCalled();
			expect(adoptionNudges.trackExposure).toHaveBeenCalledWith('assistant_offer');
		});

		it.each([0, undefined])('tracks no exposure with a balance of %s', async (balance) => {
			aiGateway.balance = balance;
			setup();
			await flushPromises();

			expect(adoptionNudges.trackExposure).not.toHaveBeenCalled();
		});
	});

	// Nothing loads for a card the user would not see.
	it.each<[string, () => void]>([
		['while the run is going', () => {}],
		['when Gateway credits are off', () => (settings.isAiGatewayEnabled = false)],
		// "Add N tools" sends a message, so the card follows the composer's send limits.
		['when the composer cannot send', () => {}],
	])('loads nothing %s', async (name, arrange) => {
		arrange();
		const { offer } = setup({
			isStreaming: name === 'while the run is going',
			canSend: name !== 'when the composer cannot send',
		});
		await flushPromises();

		expect(offer.value).toBeNull();
		expect(fetchMcpRegistryCatalog).not.toHaveBeenCalled();
		expect(getAgent).not.toHaveBeenCalled();
	});

	it('loads nothing without an Agent change', async () => {
		const { offer, artifactTurns } = setup();
		artifactTurns.value = [turn('user'), turn('assistant')];
		await flushPromises();

		expect(offer.value).toBeNull();
		expect(getAgent).not.toHaveBeenCalled();
	});

	it('shows the offer once the run settles', async () => {
		const { offer, isStreaming } = setup({ isStreaming: true });
		await flushPromises();
		expect(offer.value).toBeNull();

		isStreaming.value = false;
		await flushPromises();

		expect(offer.value?.chips).toHaveLength(1);
	});

	// After the Assistant adds the actions, the next change shows the new MCP servers.
	it('reads the Agent again after a new change', async () => {
		const { offer, artifactTurns } = setup();
		await flushPromises();
		getAgent.mockResolvedValue(
			agent({
				instructions: 'Summarize the news for me',
				mcpServers: [
					{ name: 'Search the web', metadata: { nodeTypeName: searchTheWeb.nodeTypeName } },
				],
			}),
		);

		artifactTurns.value = [
			turn('user'),
			turn('assistant', 'agent-reply', [agentChange(), agentChange('agent-change-2')]),
		];
		await flushPromises();

		expect(getAgent).toHaveBeenCalledTimes(2);
		expect(offer.value).toBeNull();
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
		const { offer } = setup();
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
			turn('assistant', 'agent-reply', [agentChange(), failedCall]),
		];
		await flushPromises();

		expect(offer.value).toBeNull();
	});

	// The send of the draft adds the attached action, so the card has nothing left to add.
	it('shows no card once the draft attaches every offered action', async () => {
		const { offer, attachedSlugs } = setup();
		await flushPromises();

		attachedSlugs.value = [searchTheWeb.slug];

		expect(offer.value).toBeNull();
	});

	it('shows no offer when loading the Agent fails', async () => {
		getAgent.mockRejectedValue(new Error('gone'));
		const { offer } = setup();
		await flushPromises();

		expect(offer.value).toBeNull();
	});

	it('clears the previous offer while loading a new Agent', async () => {
		const { isStreaming, offer, artifactTurns } = setup();
		await flushPromises();
		expect(offer.value).not.toBeNull();
		isStreaming.value = true;
		await flushPromises();

		getAgent.mockResolvedValue(
			agent({
				instructions: 'Summarize the news',
				mcpServers: [{ name: 'Search', metadata: { nodeTypeName: searchTheWeb.nodeTypeName } }],
			}),
		);
		artifactTurns.value = [
			turn('user'),
			turn('assistant', 'agent-reply', [agentChange('agent-change-2', 'agent-2')]),
		];
		isStreaming.value = false;
		expect(offer.value).toBeNull();
		await flushPromises();
		expect(offer.value).toBeNull();
	});

	// The older Agent already has the action, so its data would take the offer away.
	const olderAgent = agent({
		mcpServers: [{ name: 'Search', metadata: { nodeTypeName: searchTheWeb.nodeTypeName } }],
	});
	it.each<[string, (load: PromiseWithResolvers<unknown>) => void]>([
		['fails', (load) => load.reject(new Error('gone'))],
		['completes', (load) => load.resolve(olderAgent)],
	])('keeps the offer of a newer Agent when an older load %s later', async (_name, settle) => {
		const olderLoad = Promise.withResolvers<unknown>();
		getAgent.mockReturnValueOnce(olderLoad.promise);
		const { offer, artifactTurns } = setup();
		await flushPromises();

		artifactTurns.value = [
			turn('user'),
			turn('assistant', 'agent-reply', [agentChange('agent-change-2', 'agent-2')]),
		];
		await flushPromises();
		expect(offer.value?.targetId).toBe('agent-2');

		settle(olderLoad);
		await flushPromises();

		expect(offer.value?.targetId).toBe('agent-2');
	});

	it('leaves out the actions picked in the @ menu', async () => {
		const { offer, hiddenSlugs } = setup();
		await flushPromises();

		hiddenSlugs.value = [searchTheWeb.slug];

		expect(offer.value).toBeNull();
	});

	describe('under a reply that only answers a question', () => {
		it('offers the actions that the question names', async () => {
			getAgent.mockResolvedValue(agent({ instructions: 'Answer support questions' }));
			const { offer, artifactTurns, requestText } = setup();
			artifactTurns.value = answerReply;
			requestText.value = 'What is the best way to get the news too?';
			await flushPromises();

			expect(offer.value?.chips.map(({ slug }) => slug)).toEqual([searchTheWeb.slug]);
		});

		it.each([
			workflowBuild,
			{ ...workflowBuild, result: undefined, error: 'Stopped' },
			{ ...workflowBuild, result: { success: false } },
			{ ...workflowBuild, toolName: 'agent_builder_select_agent', result: { agentId: 'agent-2' } },
		])('does not reuse the previous Agent after $toolName ($result)', async (call) => {
			const { offer, artifactTurns, isStreaming } = setup({ isStreaming: true });
			artifactTurns.value = [
				...agentReply,
				turn('user', 'question'),
				turn('assistant', 'reply', [call]),
			];
			isStreaming.value = false;
			await flushPromises();

			expect(offer.value).toBeNull();
			expect(getAgent).not.toHaveBeenCalled();
			expect(adoptionNudges.trackExposure).not.toHaveBeenCalled();
		});

		it('offers nothing when the test of the previous Agent failed', async () => {
			const failedTest: ArtifactToolCall = {
				toolCallId: 'agent-test',
				toolName: 'agent_builder_call_agent',
				args: {},
				result: { status: 'error' },
				isLoading: false,
			};
			const { offer, artifactTurns, requestText, isStreaming } = setup({ isStreaming: true });
			artifactTurns.value = [
				turn('user'),
				turn('assistant', 'agent-reply', [agentChange(), failedTest]),
				turn('user', 'question'),
				turn('assistant', 'answer'),
			];
			requestText.value = 'What is the best way to get the news too?';
			isStreaming.value = false;
			await flushPromises();

			expect(offer.value).toBeNull();
			expect(getAgent).not.toHaveBeenCalled();
			expect(adoptionNudges.trackExposure).not.toHaveBeenCalled();
		});

		it('loads nothing more when the question names no task', async () => {
			const { offer, artifactTurns, requestText } = setup();
			await flushPromises();
			vi.clearAllMocks();

			artifactTurns.value = answerReply;
			requestText.value = 'Thanks, can you rename it?';
			await flushPromises();

			expect(offer.value).toBeNull();
			expect(fetchWallet).not.toHaveBeenCalled();
			expect(getAgent).not.toHaveBeenCalled();
		});
	});

	// The offer belongs to the build reply, so any later message takes it away.
	it('takes the offer away once the user sends another message', async () => {
		const { offer, artifactTurns } = setup();
		await flushPromises();
		expect(offer.value).not.toBeNull();

		artifactTurns.value = [...agentReply, turn('user')];
		await flushPromises();

		expect(offer.value).toBeNull();
	});
});
