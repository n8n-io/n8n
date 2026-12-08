import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { nextTick, ref } from 'vue';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mockedStore } from '@/__tests__/utils';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { useBalanceBadgeVariant } from './useBalanceBadgeVariant';

const trackMock = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

describe('useBalanceBadgeVariant', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia({ stubActions: false }));
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
	});

	it.each([
		{ balance: undefined, variant: 'success' },
		{ balance: 5, variant: 'success' },
		{ balance: 0.5, variant: 'success' },
		{ balance: 0.49, variant: 'warning' },
		{ balance: 0, variant: 'danger' },
		{ balance: -0.01, variant: 'danger' },
	])('is $variant when the balance is $balance', ({ balance, variant }) => {
		mockedStore(useAiGatewayStore).balance = balance;

		expect(useBalanceBadgeVariant().variant.value).toBe(variant);
	});

	it('stays success for the control group', () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('control');
		mockedStore(useAiGatewayStore).balance = 0;

		expect(useBalanceBadgeVariant().variant.value).toBe('success');
	});

	it('tracks the exposure when the balance becomes low', async () => {
		const aiGatewayStore = mockedStore(useAiGatewayStore);
		aiGatewayStore.balance = undefined;
		useBalanceBadgeVariant().trackExposureWhenLow(() => true);
		expect(trackMock).not.toHaveBeenCalled();

		aiGatewayStore.balance = 0.2;
		await nextTick();

		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'settings_badge', variant: 'variant' }),
		);
	});

	it('tracks the exposure only once the badge is visible', async () => {
		mockedStore(useAiGatewayStore).balance = 0;
		const isVisible = ref(false);

		useBalanceBadgeVariant().trackExposureWhenLow(() => isVisible.value);
		expect(trackMock).not.toHaveBeenCalled();

		isVisible.value = true;
		await nextTick();

		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'settings_badge' }),
		);
	});

	it('does not track the exposure while the balance is fine', () => {
		mockedStore(useAiGatewayStore).balance = 3;

		useBalanceBadgeVariant().trackExposureWhenLow(() => true);

		expect(trackMock).not.toHaveBeenCalled();
	});
});
