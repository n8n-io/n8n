import type { AiGatewayUsageEntry } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { mockedStore } from '@/__tests__/utils';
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
	});

	it('shows the runs left after a workflow reply that used Gateway credits', async () => {
		setBalance(0.35);
		vi.mocked(getGatewayUsage).mockResolvedValue({
			entries: [usage('exec-1', 0.1), usage('exec-2', 0.1)],
			total: 2,
		});
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('n8n_chat');

		await checkAfterReply({ chatKey: 'chat-1', workflowId: 'wf-1', executionId: 'exec-2' });

		expect(nudge.value).toEqual({ level: 'low', balance: 0.35, runsLeft: 3 });
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'n8n_chat', variant: 'variant' }),
		);
	});

	it('shows nothing when the workflow has no Gateway usage', async () => {
		setBalance(0.35);
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('n8n_chat');

		await checkAfterReply({ chatKey: 'chat-1', workflowId: 'wf-1', executionId: 'exec-1' });

		expect(nudge.value).toBeUndefined();
		expect(trackMock).not.toHaveBeenCalled();
	});

	it('trusts the caller when it knows that the reply used Gateway credits', async () => {
		setBalance(0.2);
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('agent_chat');

		await checkAfterReply({ chatKey: 'session-1', usesGatewayCredits: true });

		expect(nudge.value).toEqual({ level: 'low', balance: 0.2, runsLeft: 0 });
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

	it('counts the control group as exposed but shows it nothing', async () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('control');
		setBalance(0.2);
		const { nudge, checkAfterReply } = useLowBalanceChatNudge('canvas_chat');

		await checkAfterReply({ chatKey: 'chat-1', usesGatewayCredits: true });

		expect(nudge.value).toBeUndefined();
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
