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

		store.trackExposure('node_credential_backup');
		store.trackExposure('node_credential_backup');

		expect(store.shouldShowNudges).toBe(true);
		expect(store.isInExperiment).toBe(true);
		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			{
				placement: 'node_credential_backup',
				variant: 'variant',
				'$feature/171_gateway_credits_adoption_nudges': 'variant',
			},
		);
	});

	it('shows no nudges to the control group, but tracks its exposure', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('control');
		const store = useGatewayCreditsAdoptionNudgesStore();

		store.trackExposure('node_credential_backup');

		expect(store.shouldShowNudges).toBe(false);
		expect(store.isInExperiment).toBe(true);
		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'node_credential_backup', variant: 'control' }),
		);
	});

	it('tracks an exposure from before the flag loaded once the variant arrives', async () => {
		const flagValue = ref<string | undefined>();
		mockedStore(usePostHog).getVariant.mockImplementation(() => flagValue.value);
		const store = useGatewayCreditsAdoptionNudgesStore();

		store.trackExposure('node_credential_backup');
		expect(trackMock).not.toHaveBeenCalled();

		flagValue.value = 'variant';
		await nextTick();

		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'node_credential_backup', variant: 'variant' }),
		);
	});

	it.each([undefined, false, 'unknown-variant'])(
		'shows no nudges and tracks nothing when the flag value is %s',
		(flagValue) => {
			mockedStore(usePostHog).getVariant.mockReturnValue(flagValue);
			const store = useGatewayCreditsAdoptionNudgesStore();

			store.trackExposure('node_credential_backup');

			expect(store.shouldShowNudges).toBe(false);
			expect(store.isInExperiment).toBe(false);
			expect(trackMock).not.toHaveBeenCalled();
		},
	);
});
