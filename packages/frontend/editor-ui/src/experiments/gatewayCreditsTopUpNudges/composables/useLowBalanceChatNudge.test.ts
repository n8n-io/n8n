import type { AiGatewayUsageEntry } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { ref } from 'vue';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { mockedStore } from '@/__tests__/utils';
import { createTestNode } from '@/__tests__/mocks';
import { getWorkflow } from '@/app/api/workflows';
import type { IWorkflowDb } from '@/Interface';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { getGatewayUsage } from '@/features/ai/assistant/assistant.api';
import { useLowBalanceChatNudge } from './useLowBalanceChatNudge';

const trackMock = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

vi.mock('@/features/ai/assistant/assistant.api', () => ({
	getGatewayUsage: vi.fn(),
}));

vi.mock('@/app/api/workflows', () => ({
	getWorkflow: vi.fn(),
}));

const gatewayNode = createTestNode({
	name: 'OpenAI Chat Model',
	credentials: { openAiApi: { id: 'cred-1', name: 'Gateway', __aiGatewayManaged: true } },
});
const ownCredentialNode = createTestNode({
	name: 'Own OpenAI',
	credentials: { openAiApi: { id: 'cred-2', name: 'Mine' } },
});

function setWorkflowNodes(nodes: Array<ReturnType<typeof createTestNode>>) {
	vi.mocked(getWorkflow).mockResolvedValue({ id: 'wf-1', nodes } as unknown as IWorkflowDb);
}

function usage(executionId: string, cost: number): AiGatewayUsageEntry {
	return {
		provider: 'openai',
		model: 'gpt-5-mini',
		timestamp: 0,
		cost,
		metadata: { executionId, workflowId: 'wf-1' },
	};
}

function setBalance(balance: number | undefined) {
	const aiGatewayStore = mockedStore(useAiGatewayStore);
	aiGatewayStore.fetchWallet.mockImplementation(async () => {
		aiGatewayStore.balance = balance;
	});
}

describe('useLowBalanceChatNudge', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia({ stubActions: false }));
		mockedStore(useSettingsStore).isAiGatewayEnabled = true;
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
		vi.mocked(getGatewayUsage).mockResolvedValue({ entries: [], total: 0 });
		setWorkflowNodes([gatewayNode]);
	});

	it('shows the runs left after a workflow reply that used Gateway credits', async () => {
		setBalance(0.35);
		vi.mocked(getGatewayUsage).mockResolvedValue({
			entries: [usage('exec-1', 0.1), usage('exec-2', 0.1)],
			total: 2,
		});
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('n8n_chat');

		const shown = await checkAfterReply({ chatKey: 'chat-1', workflowId: 'wf-1' });

		expect(shown).toBe(true);
		expect(nudge.value).toEqual({ level: 'low', balance: 0.35, runsLeft: 3 });
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'n8n_chat', variant: 'variant' }),
		);
	});

	it('shows the balance when the Gateway returns no usage', async () => {
		setBalance(0.35);
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('n8n_chat');

		await checkAfterReply({ chatKey: 'chat-1', workflowId: 'wf-1' });

		expect(nudge.value).toEqual({ level: 'low', balance: 0.35, runsLeft: 0 });
	});

	it('shows nothing when the workflow does not use Gateway credits', async () => {
		setBalance(0.35);
		setWorkflowNodes([ownCredentialNode]);
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('n8n_chat');

		const shown = await checkAfterReply({ chatKey: 'chat-1', workflowId: 'wf-1' });

		expect(shown).toBe(false);
		expect(nudge.value).toBeUndefined();
		expect(trackMock).not.toHaveBeenCalled();
		expect(useAiGatewayStore().fetchWallet).not.toHaveBeenCalled();
	});

	it('reads each workflow once', async () => {
		setBalance(0.35);
		setWorkflowNodes([ownCredentialNode]);
		const { checkAfterReply } = useLowBalanceChatNudge('n8n_chat');

		await checkAfterReply({ chatKey: 'chat-1', workflowId: 'wf-1' });
		await checkAfterReply({ chatKey: 'chat-2', workflowId: 'wf-1' });

		expect(getWorkflow).toHaveBeenCalledTimes(1);
	});

	it('makes no requests for a user outside the experiment', async () => {
		mockedStore(usePostHog).getVariant.mockReturnValue(undefined);
		setBalance(0.35);
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('n8n_chat');

		await checkAfterReply({ chatKey: 'chat-1', workflowId: 'wf-1' });

		expect(nudge.value).toBeUndefined();
		expect(getWorkflow).not.toHaveBeenCalled();
		expect(useAiGatewayStore().fetchWallet).not.toHaveBeenCalled();
	});

	it('shows nothing when the workflow cannot be read', async () => {
		setBalance(0.35);
		vi.mocked(getWorkflow).mockRejectedValue(new Error('Not found'));
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('n8n_chat');

		await checkAfterReply({ chatKey: 'chat-1', workflowId: 'wf-1' });

		expect(nudge.value).toBeUndefined();
	});

	it('trusts the caller when it knows that the reply used Gateway credits', async () => {
		setBalance(0.2);
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('agent_chat');

		await checkAfterReply({ chatKey: 'session-1', usesGatewayCredits: true });

		expect(nudge.value).toEqual({ level: 'low', balance: 0.2, runsLeft: 0 });
		expect(getWorkflow).not.toHaveBeenCalled();
		expect(getGatewayUsage).not.toHaveBeenCalled();
	});

	it('does nothing when the reply did not use Gateway credits', async () => {
		setBalance(0.2);
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('agent_chat');

		await checkAfterReply({ chatKey: 'session-1', usesGatewayCredits: false });

		expect(nudge.value).toBeUndefined();
		expect(useAiGatewayStore().fetchWallet).not.toHaveBeenCalled();
	});

	it('shows the empty card unless the chat opts out', async () => {
		setBalance(0);
		const canvas = useLowBalanceChatNudge('canvas_chat');
		const agent = useLowBalanceChatNudge('agent_chat', { includeEmpty: false });

		await canvas.checkAfterReply({ chatKey: 'chat-1', usesGatewayCredits: true });
		await agent.checkAfterReply({ chatKey: 'chat-1', usesGatewayCredits: true });

		expect(canvas.nudge.value?.level).toBe('empty');
		expect(agent.nudge.value).toBeUndefined();
	});

	it('shows the card once per chat', async () => {
		setBalance(0.2);
		const { nudge, checkAfterReply, dismiss } = useLowBalanceChatNudge('agent_chat');

		await checkAfterReply({ chatKey: 'chat-1', usesGatewayCredits: true });
		dismiss();
		await checkAfterReply({ chatKey: 'chat-1', usesGatewayCredits: true });
		expect(nudge.value).toBeUndefined();

		await checkAfterReply({ chatKey: 'chat-2', usesGatewayCredits: true });
		expect(nudge.value).toBeDefined();
	});

	it('shows the card only in the chat that it belongs to', async () => {
		setBalance(0.2);
		const openChat = ref('chat-1');
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('canvas_chat', {
			currentChatKey: () => openChat.value,
		});

		await checkAfterReply({ chatKey: 'chat-1', usesGatewayCredits: true });
		expect(nudge.value).toBeDefined();

		openChat.value = 'chat-2';
		expect(nudge.value).toBeUndefined();

		openChat.value = 'chat-1';
		expect(nudge.value).toBeDefined();
	});

	it.each(['wallet', 'usage'] as const)(
		'keeps the card of the open chat when the user switches chats during the %s read',
		async (read) => {
			setBalance(0.2);
			const openChat = ref('chat-2');
			const { nudge, checkAfterReply } = useLowBalanceChatNudge('canvas_chat', {
				currentChatKey: () => openChat.value,
			});
			await checkAfterReply({ chatKey: 'chat-2', usesGatewayCredits: true });
			const chat2Nudge = nudge.value;
			expect(chat2Nudge).toBeDefined();

			openChat.value = 'chat-1';
			if (read === 'wallet') {
				const aiGatewayStore = mockedStore(useAiGatewayStore);
				aiGatewayStore.fetchWallet.mockImplementation(async () => {
					openChat.value = 'chat-2';
				});
			} else {
				vi.mocked(getGatewayUsage).mockImplementation(async () => {
					openChat.value = 'chat-2';
					return { entries: [], total: 0 };
				});
			}
			await checkAfterReply({ chatKey: 'chat-1', workflowId: 'wf-1' });

			expect(nudge.value).toEqual(chat2Nudge);
		},
	);

	it('makes no requests for a chat that already showed the card', async () => {
		setBalance(0.2);
		const { checkAfterReply } = useLowBalanceChatNudge('canvas_chat');
		await checkAfterReply({ chatKey: 'chat-1', workflowId: 'wf-1' });
		vi.clearAllMocks();

		await checkAfterReply({ chatKey: 'chat-1', workflowId: 'wf-1' });

		expect(useAiGatewayStore().fetchWallet).not.toHaveBeenCalled();
		expect(getWorkflow).not.toHaveBeenCalled();
	});

	it('counts one exposure when two replies of the same chat end together', async () => {
		setBalance(0.2);
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('canvas_chat');

		await Promise.all([
			checkAfterReply({ chatKey: 'chat-1', usesGatewayCredits: true }),
			checkAfterReply({ chatKey: 'chat-1', usesGatewayCredits: true }),
		]);

		expect(nudge.value).toBeDefined();
		expect(trackMock).toHaveBeenCalledTimes(1);
	});

	it('does not read the run costs when the balance is empty', async () => {
		setBalance(0);
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('canvas_chat');

		await checkAfterReply({ chatKey: 'chat-1', workflowId: 'wf-1' });

		expect(nudge.value).toEqual({ level: 'empty', balance: 0, runsLeft: 0 });
		expect(getGatewayUsage).not.toHaveBeenCalled();
	});

	it('counts the control group as exposed but shows it nothing', async () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('control');
		setBalance(0.2);
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('canvas_chat');

		await checkAfterReply({ chatKey: 'chat-1', workflowId: 'wf-1' });

		expect(nudge.value).toBeUndefined();
		expect(getGatewayUsage).not.toHaveBeenCalled();
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'canvas_chat', variant: 'control' }),
		);
	});

	it.each([0.5, undefined])('does nothing when the balance is %s', async (balance) => {
		setBalance(balance);
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('canvas_chat');

		await checkAfterReply({ chatKey: 'chat-1', usesGatewayCredits: true });

		expect(nudge.value).toBeUndefined();
		expect(trackMock).not.toHaveBeenCalled();
	});

	it('keeps the balance that the caller refreshed', async () => {
		mockedStore(useAiGatewayStore).balance = 0.2;
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('canvas_chat');

		await checkAfterReply(
			{ chatKey: 'chat-1', usesGatewayCredits: true },
			{ refreshWallet: false },
		);

		expect(useAiGatewayStore().fetchWallet).not.toHaveBeenCalled();
		expect(nudge.value?.level).toBe('low');
	});
});
