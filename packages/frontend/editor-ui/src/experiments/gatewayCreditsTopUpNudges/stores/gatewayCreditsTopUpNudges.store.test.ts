import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { nextTick, ref } from 'vue';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mockedStore } from '@/__tests__/utils';
import { usePostHog } from '@/app/stores/posthog.store';
import { useGatewayCreditsTopUpNudgesStore } from './gatewayCreditsTopUpNudges.store';

const trackMock = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

describe('useGatewayCreditsTopUpNudgesStore', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia({ stubActions: false }));
	});

	it('shows nudges and tracks one exposure per placement for the variant', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
		const store = useGatewayCreditsTopUpNudgesStore();

		store.trackExposure('canvas_run_toast');
		store.trackExposure('canvas_run_toast');

		expect(store.shouldShowNudges).toBe(true);
		expect(trackMock).toHaveBeenCalledTimes(1);
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			{
				placement: 'canvas_run_toast',
				variant: 'variant',
				'$feature/168_gateway_credits_top_up_nudges': 'variant',
			},
		);
	});

	it('tracks an exposure from before the flag loaded once the variant arrives', async () => {
		const flagValue = ref<string | undefined>();
		mockedStore(usePostHog).getVariant.mockImplementation(() => flagValue.value);
		const store = useGatewayCreditsTopUpNudgesStore();

		store.trackExposure('editor_header');
		expect(trackMock).not.toHaveBeenCalled();

		flagValue.value = 'control';
		await nextTick();

		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'editor_header', variant: 'control' }),
		);
	});

	it('remembers which chats showed their card', () => {
		const store = useGatewayCreditsTopUpNudgesStore();

		expect(store.isChatNudgeClaimed('agent_chat', 'chat-1')).toBe(false);
		expect(store.claimChatNudge('agent_chat', 'chat-1')).toBe(true);
		expect(store.isChatNudgeClaimed('agent_chat', 'chat-1')).toBe(true);
		expect(store.claimChatNudge('agent_chat', 'chat-1')).toBe(false);
		expect(store.isChatNudgeClaimed('canvas_chat', 'chat-1')).toBe(false);
	});

	it.each([undefined, false, 'unknown-variant'])(
		'shows no nudges and tracks nothing when the flag value is %s',
		(flagValue) => {
			mockedStore(usePostHog).getVariant.mockReturnValue(flagValue);
			const store = useGatewayCreditsTopUpNudgesStore();

			store.trackExposure('canvas_run_toast');

			expect(store.shouldShowNudges).toBe(false);
			expect(store.isInExperiment).toBe(false);
			expect(trackMock).not.toHaveBeenCalled();
		},
	);
});
