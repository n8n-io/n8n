import { useUsersStore } from '@n8n/stores/users.store';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { nextTick, ref } from 'vue';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mockedStore } from '@/__tests__/utils';
import { usePostHog } from '@/app/stores/posthog.store';
import { useGatewayCreditsAdoptionNudgesStore } from './gatewayCreditsAdoptionNudges.store';

const trackMock = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

describe('useGatewayCreditsAdoptionNudgesStore', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia({ stubActions: false }));
	});

	it('shows nudges and tracks one exposure per placement for the variant', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
		const store = useGatewayCreditsAdoptionNudgesStore();

		store.trackExposure('assistant_mention_picker');
		store.trackExposure('assistant_mention_picker');
		store.trackExposure('agent_tools_modal');

		expect(store.shouldShowNudges).toBe(true);
		expect(store.isInExperiment).toBe(true);
		expect(trackMock).toHaveBeenCalledTimes(2);
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			{
				placement: 'assistant_mention_picker',
				variant: 'variant',
				'$feature/171_gateway_credits_adoption_nudges': 'variant',
			},
		);
	});

	it('counts another user in the same tab separately', async () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
		const store = useGatewayCreditsAdoptionNudgesStore();
		store.trackExposure('assistant_mention_picker');
		mockedStore(useUsersStore).currentUserId = 'second-user';
		await nextTick();
		store.trackExposure('assistant_mention_picker');
		expect(trackMock).toHaveBeenCalledTimes(2);
	});

	it('shows no nudges to the control group, but tracks its exposure', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('control');
		const store = useGatewayCreditsAdoptionNudgesStore();

		store.trackExposure('assistant_offer');

		expect(store.shouldShowNudges).toBe(false);
		expect(store.isInExperiment).toBe(true);
		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'assistant_offer', variant: 'control' }),
		);
	});

	it('tracks an exposure from before the flag loaded once the variant arrives', async () => {
		const flagValue = ref<string | undefined>();
		mockedStore(usePostHog).getVariant.mockImplementation(() => flagValue.value);
		const store = useGatewayCreditsAdoptionNudgesStore();

		store.trackExposure('agent_tools_modal');
		expect(trackMock).not.toHaveBeenCalled();

		flagValue.value = 'variant';
		await nextTick();

		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'agent_tools_modal', variant: 'variant' }),
		);
	});

	it.each([undefined, false, 'unknown-variant'])(
		'shows no nudges and tracks nothing when the flag value is %s',
		(flagValue) => {
			mockedStore(usePostHog).getVariant.mockReturnValue(flagValue);
			const store = useGatewayCreditsAdoptionNudgesStore();

			store.trackExposure('assistant_offer');

			expect(store.shouldShowNudges).toBe(false);
			expect(store.isInExperiment).toBe(false);
			expect(trackMock).not.toHaveBeenCalled();
		},
	);
});
